import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { tick } from "svelte";
import { get } from "svelte/store";

import Player from "../Player.svelte";
import { settings } from "../../utils/settings.utils.js";

class FakeAudio {
  /** @type {FakeAudio[]} */
  static instances = [];

  /** @type {Map<string, (() => void)[]>} */
  listeners = new Map();

  constructor() {
    this.src = "";
    this.currentTime = 0;
    this.duration = 0;
    this.volume = 1;
    this.readyState = 0;
    this.networkState = 0;
    /** @type {{ code: number } | null} */
    this.error = null;
    this.play = vi.fn().mockResolvedValue(undefined);
    this.pause = vi.fn();
    this.load = vi.fn();
    // The browser starts a fresh load asynchronously after `load()`; a fake
    // that never does would leave a restart window open forever.
    const fake = this;
    this.load = vi.fn(() => {
      if (fake.attributes.src) queueMicrotask(() => fake.emit("loadstart"));
    });
    /** @type {Record<string, string>} */
    this.attributes = {};
    FakeAudio.instances.push(this);
    /** An attribute write is a property write, as on a real element. */
    const self = this;
    Object.defineProperty(this, "src", {
      get() {
        return self.attributes.src ?? "";
      },
      set(/** @type {string} */ value) {
        self.attributes.src = value;
      },
      enumerable: true,
      configurable: true,
    });
  }

  /**
   * The attributes set on the element, so `getAttribute("src")` tells a
   * cleared source apart from an assigned one, as in the browser.
   * @param {string} name
   * @returns {string | null}
   */
  getAttribute(name) {
    return this.attributes[name] ?? null;
  }

  /**
   * @param {string} type
   * @param {() => void} listener
   */
  addEventListener(type, listener) {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  /**
   * @param {string} type
   * @param {() => void} listener
   */
  removeEventListener(type, listener) {
    this.listeners.set(
      type,
      (this.listeners.get(type) ?? []).filter((item) => item !== listener),
    );
  }

  /**
   * @param {string} type
   */
  emit(type) {
    for (const listener of this.listeners.get(type) ?? []) listener();
  }
}

const audioFile = {
  url: "/api/audio?token=abc",
  name: "song.mp3",
  type: "audio/mpeg",
};

/** @type {Record<string, any>} */
let originalSettings;

describe("Player", () => {
  /** @type {import("vitest").MockInstance<typeof window.dispatchEvent>} */
  let dispatchSpy;
  /** @type {{ path: string, time: number, playing: boolean }[]} */
  let seekRequestCalls = [];
  /** The real dispatcher, kept because the spy only records calls. */
  const realDispatch = window.dispatchEvent.bind(window);

  beforeEach(() => {
    FakeAudio.instances = [];
    vi.stubGlobal("Audio", FakeAudio);
    originalSettings = get(settings);
    settings.set({ ...originalSettings, enablePlayer: true });

    // The player announces a seek restart to the app, which owns the audio
    // token, through `window.dispatchEvent`. Spying watches every event the
    // player emits; jsdom shares one window across this file, so a listener
    // would be left behind for later tests.
    seekRequestCalls = [];
    dispatchSpy = vi
      .spyOn(window, "dispatchEvent")
      .mockImplementation((event) => {
        realDispatch(/** @type {Event} */ (event));
        return true;
      })
      .mockClear();
  });

  /**
   * Details of the events of *type* the player dispatched so far.
   * @param {string} type
   * @returns {unknown[]}
   */
  function dispatched(type) {
    return dispatchSpy.mock.calls
      .map(([event]) => /** @type {CustomEvent} */ (event))
      .filter((event) => event instanceof CustomEvent)
      .filter((event) => event.type === type)
      .map((event) => event.detail);
  }

  /**
   * Seek restarts the player reported to whoever subscribed, in order.
   * @returns {{ path: string, time: number, playing: boolean }[]}
   */
  function seekRequests() {
    return seekRequestCalls;
  }

  afterEach(() => {
    settings.set(originalSettings);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /**
   * @returns {FakeAudio}
   */
  function currentAudio() {
    const audio = FakeAudio.instances.at(-1);
    if (!audio) throw new Error("Audio element was not created");
    return audio;
  }

  it("starts with no file and a disabled play button", () => {
    render(Player, { props: { audioFile: null } });

    expect(screen.getByText("No file loaded")).toBeTruthy();
    const button = screen.getByTitle("Play");
    expect(/** @type {HTMLButtonElement} */ (button).disabled).toBe(true);
  });

  it("shows the filename and toggles playback", async () => {
    render(Player, { props: { audioFile } });
    const audio = currentAudio();

    expect(screen.getByText("song.mp3")).toBeTruthy();
    await fireEvent.click(screen.getByTitle("Play"));

    await waitFor(() => expect(screen.getByTitle("Pause")).toBeTruthy());
    expect(audio.src).toBe(audioFile.url);
    expect(audio.play).toHaveBeenCalledTimes(1);
    expect(audio.volume).toBeCloseTo(0.05);

    await fireEvent.click(screen.getByTitle("Pause"));

    expect(audio.pause).toHaveBeenCalledTimes(1);
    expect(screen.getByTitle("Play")).toBeTruthy();
  });

  it("updates the clock on timeupdate and notifies the parent", async () => {
    const ontimeupdate = vi.fn();
    render(Player, { props: { audioFile, ontimeupdate } });
    const audio = currentAudio();
    audio.duration = 100;
    audio.currentTime = 65;
    audio.emit("loadedmetadata");
    audio.emit("timeupdate");

    await waitFor(() => expect(screen.getByText("1:05 / 1:40")).toBeTruthy());
    expect(ontimeupdate).toHaveBeenCalledWith(65);
  });

  it("seeks from a click on the progress bar", async () => {
    const ontimeupdate = vi.fn();
    const { container } = render(Player, {
      props: { audioFile, ontimeupdate },
    });
    const audio = currentAudio();
    audio.duration = 200;
    audio.readyState = 4; /* HAVE_ENOUGH_DATA */
    audio.emit("loadedmetadata");
    const progress = /** @type {HTMLElement} */ (
      container.querySelector(".progress-bar")
    );
    progress.getBoundingClientRect = () =>
      /** @type {DOMRect} */ ({ left: 0, width: 200, top: 0, height: 3 });

    await fireEvent.click(progress, { clientX: 50 });

    expect(audio.currentTime).toBe(50);
    expect(ontimeupdate).toHaveBeenCalledWith(50);
  });

  it("seeks on a lyrics-seek event", async () => {
    const ontimeupdate = vi.fn();
    render(Player, { props: { audioFile, ontimeupdate } });
    const audio = currentAudio();
    audio.duration = 100;
    audio.readyState = 4; /* HAVE_ENOUGH_DATA */
    audio.emit("loadedmetadata");

    emitToWindow(new CustomEvent("lyrics-seek", { detail: { time: 42 } }));

    expect(audio.currentTime).toBe(42);
    expect(audio.play).toHaveBeenCalled();
    expect(ontimeupdate).toHaveBeenCalledWith(42);
  });

  it("loads and saves the volume", async () => {
    localStorage.setItem("player-volume", "0.3");
    render(Player, { props: { audioFile } });
    const audio = currentAudio();
    const slider = /** @type {HTMLInputElement} */ (screen.getByRole("slider"));

    expect(audio.volume).toBeCloseTo(0.3);
    expect(slider.value).toBe("0.3");

    await fireEvent.input(slider, { target: { value: "0.5" } });

    expect(audio.volume).toBeCloseTo(0.5);
    expect(localStorage.getItem("player-volume")).toBe("0.5");
  });

  it("disables every control when the player is off in settings", () => {
    settings.set({ ...originalSettings, enablePlayer: false });

    render(Player, { props: { audioFile } });

    expect(screen.getByText("Player Disabled")).toBeTruthy();
    expect(
      /** @type {HTMLButtonElement} */ (
        screen.getByTitle(/player is disabled/i)
      ).disabled,
    ).toBe(true);
    expect(
      /** @type {HTMLInputElement} */ (screen.getByRole("slider")).disabled,
    ).toBe(true);
  });

  it("falls back to the default volume for saved invalid values", () => {
    for (const saved of ["loud", "-0.5", "1.5"]) {
      localStorage.setItem("player-volume", saved);
      const { unmount } = render(Player, { props: { audioFile } });
      expect(currentAudio().volume).toBeCloseTo(0.05);
      unmount();
      FakeAudio.instances = [];
    }
  });

  it("logs when the saved volume cannot be read", () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });

    render(Player, { props: { audioFile } });

    expect(consoleSpy).toHaveBeenCalledWith(
      "[Player] Failed to load volume from localStorage:",
      expect.any(Error),
    );
    expect(currentAudio().volume).toBeCloseTo(0.05);
  });

  it("logs when the volume cannot be saved", async () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    render(Player, { props: { audioFile } });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full");
    });

    await fireEvent.input(screen.getByRole("slider"), {
      target: { value: "0.4" },
    });

    expect(consoleSpy).toHaveBeenCalledWith(
      "[Player] Failed to save volume to localStorage:",
      expect.any(Error),
    );
  });

  it("changes the volume with the wheel and clamps it", async () => {
    render(Player, { props: { audioFile } });
    const audio = currentAudio();
    const slider = /** @type {HTMLInputElement} */ (screen.getByRole("slider"));

    await fireEvent.wheel(slider, { deltaY: -100 });

    expect(audio.volume).toBeCloseTo(0.1);
    expect(slider.value).toBe("0.1");
    expect(localStorage.getItem("player-volume")).toBe("0.1");

    await fireEvent.wheel(slider, { deltaY: 100 });
    await fireEvent.wheel(slider, { deltaY: 100 });

    expect(audio.volume).toBe(0);
    expect(slider.value).toBe("0");

    await fireEvent.input(slider, { target: { value: "0.98" } });
    await fireEvent.wheel(slider, { deltaY: -100 });
    await fireEvent.wheel(slider, { deltaY: -100 });

    expect(audio.volume).toBe(1);
  });

  it("ignores the volume wheel while the player is disabled", async () => {
    settings.set({ ...originalSettings, enablePlayer: false });
    render(Player, { props: { audioFile } });
    const audio = currentAudio();

    await fireEvent.wheel(screen.getByRole("slider"), { deltaY: -100 });

    expect(audio.volume).toBeCloseTo(0.05);
    expect(localStorage.getItem("player-volume")).toBeNull();
  });

  it("reports a playback failure and stays paused", async () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    render(Player, { props: { audioFile } });
    const audio = currentAudio();
    audio.play.mockRejectedValueOnce(new Error("blocked"));

    await fireEvent.click(screen.getByTitle("Play"));

    await waitFor(() =>
      expect(consoleSpy).toHaveBeenCalledWith(
        "[Player] Playback failed:",
        expect.any(Error),
      ),
    );
    expect(screen.getByTitle("Play")).toBeTruthy();
  });

  it("auto-plays the next file after a track change while playing", async () => {
    const { rerender } = render(Player, { props: { audioFile } });
    const audio = currentAudio();

    await fireEvent.click(screen.getByTitle("Play"));
    await waitFor(() => expect(screen.getByTitle("Pause")).toBeTruthy());

    await rerender({
      audioFile: {
        ...audioFile,
        url: "/api/audio?token=next",
        name: "next.mp3",
      },
    });
    audio.emit("loadedmetadata");

    await waitFor(() => expect(screen.getByTitle("Pause")).toBeTruthy());
    expect(audio.src).toBe("/api/audio?token=next");
    expect(audio.play).toHaveBeenCalledTimes(2);
  });

  it("logs a failed auto-play after a track change", async () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { rerender } = render(Player, { props: { audioFile } });
    const audio = currentAudio();

    await fireEvent.click(screen.getByTitle("Play"));
    audio.play.mockRejectedValueOnce(new Error("blocked"));
    await rerender({
      audioFile: {
        ...audioFile,
        url: "/api/audio?token=next",
        name: "next.mp3",
      },
    });
    audio.emit("loadedmetadata");

    await waitFor(() =>
      expect(consoleSpy).toHaveBeenCalledWith(
        "[Player] Auto-play failed:",
        expect.any(Error),
      ),
    );
    expect(screen.getByTitle("Play")).toBeTruthy();
  });

  it("does not auto-play a track change while paused", async () => {
    const { rerender } = render(Player, { props: { audioFile } });
    const audio = currentAudio();

    await rerender({
      audioFile: {
        ...audioFile,
        url: "/api/audio?token=next",
        name: "next.mp3",
      },
    });
    audio.emit("loadedmetadata");

    expect(audio.play).not.toHaveBeenCalled();
    expect(screen.getByTitle("Play")).toBeTruthy();
  });

  it("resumes a reload at the requested time without autoplay", async () => {
    const ontimeupdate = vi.fn();
    const { rerender } = render(Player, {
      props: { audioFile, ontimeupdate },
    });
    const audio = currentAudio();

    await rerender({
      audioFile: {
        ...audioFile,
        url: "/api/audio/stream?token=next",
        startTime: 42,
        autoplay: false,
      },
    });
    audio.duration = 100;
    audio.readyState = 4; /* HAVE_ENOUGH_DATA */
    audio.emit("loadedmetadata");
    await tick();

    expect(audio.currentTime).toBe(42);
    expect(audio.play).not.toHaveBeenCalled();
    expect(ontimeupdate).toHaveBeenCalledWith(42);
  });

  it("resumes a reload at the requested time and autoplays when requested", async () => {
    const { rerender } = render(Player, { props: { audioFile } });
    const audio = currentAudio();

    await rerender({
      audioFile: {
        ...audioFile,
        url: "/api/audio/stream?token=next",
        startTime: 42,
        autoplay: true,
      },
    });
    audio.duration = 100;
    audio.emit("loadedmetadata");
    await tick();

    expect(audio.currentTime).toBe(42);
    expect(audio.play).toHaveBeenCalledTimes(1);
  });

  it("captures the live position and playing state", async () => {
    const { component } = render(Player, { props: { audioFile } });
    const audio = currentAudio();
    audio.currentTime = 37.5;
    audio.emit("timeupdate");

    await fireEvent.click(screen.getByTitle("Play"));

    expect(component.capturePlaybackState()).toEqual({
      time: 37.5,
      playing: true,
    });
  });

  it("resets the clock after the track ends", async () => {
    render(Player, { props: { audioFile } });
    const audio = currentAudio();
    await fireEvent.click(screen.getByTitle("Play"));
    await waitFor(() => expect(screen.getByTitle("Pause")).toBeTruthy());
    audio.duration = 100;
    audio.emit("loadedmetadata");

    audio.emit("ended");

    await waitFor(() => expect(screen.getByTitle("Play")).toBeTruthy());
  });

  it("logs an audio element error", () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    render(Player, { props: { audioFile } });
    const audio = currentAudio();
    audio.error = { code: 4 };

    audio.emit("error");

    expect(consoleSpy).toHaveBeenCalledWith("[Player] Audio error:", {
      code: 4,
    });
  });

  /**
   * Dispatch a DOM event the way the app and the browser do. The spy on
   * `window.dispatchEvent` only watches, it never forwards, so listeners have
   * to be called by the real dispatcher.
   * @param {CustomEvent} event
   */
  function emitToWindow(event) {
    realDispatch(event);
  }

  it("requests one stream recovery on an audio error", async () => {
    const streamFile = {
      ...audioFile,
      url: "/api/audio/stream?token=old",
      originalName: "Albums/song.mp3",
      mode: "stream",
    };
    const { rerender } = render(Player, { props: { audioFile: streamFile } });
    const audio = currentAudio();
    await fireEvent.click(screen.getByTitle("Play"));
    audio.duration = 100;
    audio.emit("loadedmetadata");
    audio.currentTime = 12.5;
    audio.emit("timeupdate");

    audio.error = { code: 2 };
    audio.emit("error");

    expect(dispatched("stream-playback-error")).toEqual([
      {
        path: "Albums/song.mp3",
        time: 12.5,
        playing: true,
        recoveryAttempt: 1,
      },
    ]);

    // Once the app has attempted a recovery, another error must not loop.
    await rerender({
      audioFile: {
        ...streamFile,
        url: "/api/audio/stream?token=new",
        recoveryAttempt: 1,
      },
    });
    audio.emit("error");

    expect(dispatched("stream-playback-error")).toHaveLength(1);
  });

  it("does not recover a blob source or a stopped stream", async () => {
    const blob = render(Player, { props: { audioFile } });
    const blobAudio = currentAudio();
    blobAudio.error = { code: 2 };
    blobAudio.emit("error");
    expect(dispatched("stream-playback-error")).toEqual([]);
    blob.unmount();

    const { component } = render(Player, {
      props: {
        audioFile: {
          ...audioFile,
          url: "/api/audio/stream?token=old",
          originalName: "Albums/song.mp3",
          mode: "stream",
        },
      },
    });
    const streamAudio = currentAudio();
    component.stop();
    streamAudio.error = { code: 2 };
    streamAudio.emit("error");

    expect(dispatched("stream-playback-error")).toEqual([]);
  });

  it("recovers a stalled stream that never reached loadedmetadata", () => {
    render(Player, {
      props: {
        audioFile: {
          ...audioFile,
          url: "/api/audio/stream?token=old",
          originalName: "Albums/next.mp3",
          mode: "stream",
        },
      },
    });
    const audio = currentAudio();

    audio.emit("stalled");

    // No metadata arrived, so the previous source's position is reused.
    expect(dispatched("stream-playback-error")).toEqual([
      {
        path: "Albums/next.mp3",
        time: 0,
        playing: false,
        recoveryAttempt: 1,
      },
    ]);
  });

  it("ignores a stall once the source has loaded or was already retried", async () => {
    const streamFile = {
      ...audioFile,
      url: "/api/audio/stream?token=old",
      originalName: "Albums/song.mp3",
      mode: "stream",
    };
    const { rerender } = render(Player, { props: { audioFile: streamFile } });
    const audio = currentAudio();

    // A stall after metadata is a slow buffer, not a failed load.
    audio.duration = 100;
    audio.emit("loadedmetadata");
    audio.emit("stalled");
    await rerender({ audioFile: { ...streamFile, recoveryAttempt: 1 } });
    audio.emit("stalled");

    expect(dispatched("stream-playback-error")).toEqual([]);
  });

  it("broadcasts time updates and answers get-current-time", async () => {
    render(Player, { props: { audioFile } });
    const audio = currentAudio();
    const timeCallback = vi.fn();
    audio.currentTime = 12.5;
    audio.emit("timeupdate");
    emitToWindow(
      new CustomEvent("get-current-time", {
        detail: { callback: timeCallback },
      }),
    );
    await tick();

    expect(dispatched("player-time-update")).toContainEqual({ time: 12.5 });
    expect(timeCallback).toHaveBeenCalledWith(12.5);
  });

  it("answers get-current-time with the live position, not the last timeupdate", () => {
    render(Player, { props: { audioFile } });
    const audio = currentAudio();
    const timeCallback = vi.fn();

    audio.currentTime = 12.5;
    audio.emit("timeupdate");

    // Playback moved on, but the browser has not fired the next timeupdate yet.
    audio.currentTime = 12.7;
    emitToWindow(
      new CustomEvent("get-current-time", {
        detail: { callback: timeCallback },
      }),
    );

    expect(timeCallback).toHaveBeenCalledWith(12.7);
  });

  // The player announces a seek restart to the app, which owns the audio
  // token. It is recorded outside the DOM: jsdom shares one `window` across
  // this file's tests, so a listener left behind would fire for every later
  // test (and a component's own handler must never answer it).
  it("moves a seek within the buffered source instead of restarting it", async () => {
    const { component } = render(Player, {
      props: {
        audioFile: {
          ...audioFile,
          url: "/api/audio/stream?token=old",
          originalName: "Albums/song.mp3",
          mode: "stream",
        },
      },
    });
    component.onStreamSeekRequest((request) => seekRequestCalls.push(request));
    const audio = currentAudio();
    audio.duration = 200;
    audio.readyState = 4; /* HAVE_ENOUGH_DATA */
    audio.emit("loadedmetadata");

    // The request is still open behind the buffered data. Moving inside it
    // costs no request; restarting would drop that request and, on a slow
    // link, leave the element rejecting every source afterwards.
    audio.networkState = 2; /* NETWORK_LOADING */
    expect(component.seekToTime(150)).toBe(true);

    expect(seekRequests()).toEqual([]);
    expect(audio.currentTime).toBe(150);
    expect(audio.src).toBe("/api/audio/stream?token=old");
  });

  it("moves a seek within a source that has only its metadata", () => {
    const { component } = render(Player, {
      props: {
        audioFile: {
          ...audioFile,
          url: "/api/audio/stream?token=old",
          originalName: "Albums/song.mp3",
          mode: "stream",
        },
      },
    });
    component.onStreamSeekRequest((request) => seekRequestCalls.push(request));
    const audio = currentAudio();
    audio.duration = 100;
    audio.emit("loadedmetadata");

    // The first chunk is still arriving and playback has not started. The
    // element can already seek inside the source it holds: it re-requests the
    // target from the same URL. Restarting here would clear that open request,
    // which is what leaves the element refusing every later source on a slow
    // link.
    audio.networkState = 2; /* NETWORK_LOADING */
    audio.readyState = 1; /* HAVE_METADATA */
    expect(component.seekToTime(40)).toBe(true);

    expect(seekRequests()).toEqual([]);
    expect(audio.currentTime).toBe(40);
    expect(audio.src).toBe("/api/audio/stream?token=old");
  });

  it("keeps a seek in place while the replacement of a restart loads", async () => {
    const streamFile = {
      ...audioFile,
      url: "/api/audio/stream?token=old",
      originalName: "Albums/song.mp3",
      mode: "stream",
    };
    const { component, rerender } = render(Player, {
      props: { audioFile: streamFile },
    });
    component.onStreamSeekRequest((request) => seekRequestCalls.push(request));
    const audio = currentAudio();
    audio.duration = 100;
    audio.emit("loadedmetadata");
    audio.networkState = 2;

    // No metadata yet: this seek has to restart, as it did before.
    component.seekToTime(30);
    await tick();
    expect(seekRequests()).toHaveLength(1);
    expect(audio.src).toBe("");

    // The app answered with a fresh source and its metadata has arrived, but
    // playback has not started. A second seek must not clear that request too:
    // the replacement can be moved in place, and detaching it again is what
    // wedged the player.
    await rerender({
      audioFile: { ...streamFile, url: "/api/audio/stream?token=new" },
    });
    await tick();
    audio.duration = 100;
    audio.readyState = 1; /* HAVE_METADATA */
    audio.networkState = 2;
    audio.emit("loadedmetadata");
    component.seekToTime(60);

    expect(seekRequests()).toHaveLength(1);
    expect(audio.currentTime).toBe(60);
    expect(audio.src).toBe("/api/audio/stream?token=new");
  });

  it("restarts the stream at the target when a seek arrives while it loads", () => {
    const ontimeupdate = vi.fn();
    const { component } = render(Player, {
      props: {
        audioFile: {
          ...audioFile,
          url: "/api/audio/stream?token=old",
          originalName: "Albums/song.mp3",
          mode: "stream",
        },
        ontimeupdate,
      },
    });
    component.onStreamSeekRequest((request) => seekRequestCalls.push(request));
    const audio = currentAudio();
    audio.duration = 100;
    audio.emit("loadedmetadata");

    // The first chunk is still arriving, so setting currentTime would only
    // queue another jump and the player would look stuck.
    audio.networkState = 2;
    expect(component.isLoadingRange()).toBe(true);

    component.seekToTime(40);
    expect(seekRequests()).toEqual([
      { path: "Albums/song.mp3", time: 40, playing: false },
    ]);
    expect(audio.src).toBe("");
    expect(audio.pause).toHaveBeenCalled();
    expect(ontimeupdate).toHaveBeenCalledWith(40);

    // Quick repeated seeks each restart with the latest target, so the
    // abandoned request never stays in flight.
    component.seekToTime(55);
    expect(seekRequests().at(-1)).toEqual({
      path: "Albums/song.mp3",
      time: 55,
      playing: false,
    });
  });

  it("keeps a seek in place while the stream is not loading", () => {
    const { component } = render(Player, {
      props: {
        audioFile: {
          ...audioFile,
          url: "/api/audio/stream?token=old",
          originalName: "Albums/song.mp3",
          mode: "stream",
        },
      },
    });
    component.onStreamSeekRequest((request) => seekRequestCalls.push(request));
    const audio = currentAudio();
    audio.duration = 100;
    audio.readyState = 4; /* HAVE_ENOUGH_DATA */
    audio.emit("loadedmetadata");
    audio.networkState = 1; /* NETWORK_IDLE */

    component.seekToTime(40);

    expect(seekRequests()).toEqual([]);
    expect(audio.currentTime).toBe(40);
    expect(component.isLoadingRange()).toBe(false);
  });

  it("restarts once per seek and ignores a stale reply", async () => {
    /** @type {{ path: string, time: number, playing: boolean }[]} */
    const calls = [];
    const { component } = render(Player, {
      props: {
        audioFile: {
          ...audioFile,
          url: "/api/audio/stream?token=old",
          originalName: "Albums/song.mp3",
          mode: "stream",
        },
      },
    });
    component.onStreamSeekRequest((request) => calls.push(request));
    const audio = currentAudio();
    audio.duration = 100;
    audio.emit("loadedmetadata");
    audio.networkState = 2;

    component.seekToTime(25);
    await tick();

    // One restart at the requested position, and the source is cleared so the
    // element stops waiting on the request it cannot interrupt.
    expect(calls).toEqual([
      { path: "Albums/song.mp3", time: 25, playing: false },
    ]);
    // The app is about to load a new source; the old one must not be reused.
    expect(audio.src).toBe("");
  });

  it("asks for playback to continue when a playing stream is sought", async () => {
    const { component } = render(Player, {
      props: {
        audioFile: {
          ...audioFile,
          url: "/api/audio/stream?token=old",
          originalName: "Albums/song.mp3",
          mode: "stream",
        },
      },
    });
    component.onStreamSeekRequest((request) => seekRequestCalls.push(request));
    const audio = currentAudio();
    audio.duration = 100;
    audio.emit("loadedmetadata");
    await fireEvent.click(screen.getByTitle("Play"));
    await waitFor(() => expect(screen.getByTitle("Pause")).toBeTruthy());

    // The first chunk is still arriving, so the seek restarts the source.
    audio.networkState = 2;
    component.seekToTime(30);
    await tick();

    expect(seekRequests()).toEqual([
      { path: "Albums/song.mp3", time: 30, playing: true },
    ]);
  });

  it("does not resume a paused stream after a seek restart", async () => {
    /**
     * @type {{ path: string, time: number, playing: boolean } | null}
     */
    let received = null;
    const view = render(Player, {
      props: {
        audioFile: {
          ...audioFile,
          url: "/api/audio/stream?token=old",
          originalName: "Albums/song.mp3",
          mode: "stream",
        },
      },
    });
    view.component.onStreamSeekRequest((request) => {
      received = request;
    });
    const audio = currentAudio();
    audio.duration = 100;
    audio.emit("loadedmetadata");
    audio.networkState = 2;

    view.component.seekToTime(30);
    await tick();

    // Nothing had played, so the reload must not start playback either.
    expect(received).toEqual({
      path: "Albums/song.mp3",
      time: 30,
      playing: false,
    });
  });

  it("does not reuse the old URL when play is pressed during a restart", async () => {
    const { component } = render(Player, {
      props: {
        audioFile: {
          ...audioFile,
          url: "/api/audio/stream?token=old",
          originalName: "Albums/song.mp3",
          mode: "stream",
        },
      },
    });
    component.onStreamSeekRequest((request) => seekRequestCalls.push(request));
    const audio = currentAudio();
    audio.duration = 100;
    audio.emit("loadedmetadata");
    audio.networkState = 2;

    component.seekToTime(30);
    await tick();
    expect(audio.src).toBe("");

    // The app has not answered yet; pressing play must not refetch the stale
    // token URL, which the element rejects as an unsuitable resource. It asks
    // the app for the position on screen instead, so a stuck restart can be
    // left without reloading the page.
    audio.play.mockClear();
    component.togglePlay();
    await tick();
    expect(audio.play).not.toHaveBeenCalled();
    expect(audio.src).toBe("");
    // A restart at the position on screen, asked to play: pressing play must
    // actually start the track, not merely re-request it.
    expect(seekRequests().at(-1)).toEqual({
      path: "Albums/song.mp3",
      time: 30,
      playing: true,
    });
  });

  it("asks the app again when a seek arrives while a restart is pending", async () => {
    const { component } = render(Player, {
      props: {
        audioFile: {
          ...audioFile,
          url: "/api/audio/stream?token=old",
          originalName: "Albums/song.mp3",
          mode: "stream",
        },
      },
    });
    component.onStreamSeekRequest((request) => seekRequestCalls.push(request));
    const audio = currentAudio();
    audio.duration = 100;
    audio.emit("loadedmetadata");
    audio.networkState = 2;

    component.seekToTime(30);
    await tick();
    expect(component.isRestartPending()).toBe(true);
    expect(seekRequests()).toHaveLength(1);

    // The first request is still crawling; a second seek supersedes it with a
    // new one instead of waiting for it.
    component.seekToTime(55);
    await tick();
    expect(seekRequests().map((request) => request.time)).toEqual([30, 55]);
  });

  it("does not recover the abort a seek restart caused", async () => {
    const streamFile = {
      ...audioFile,
      url: "/api/audio/stream?token=old",
      originalName: "Albums/song.mp3",
      mode: "stream",
    };
    const { component, rerender } = render(Player, {
      props: { audioFile: streamFile },
    });
    component.onStreamSeekRequest((request) => seekRequestCalls.push(request));
    const audio = currentAudio();
    audio.duration = 100;
    audio.emit("loadedmetadata");
    audio.networkState = 2;

    component.seekToTime(40);
    expect(audio.src).toBe("");

    // Clearing an open stream raises "Failed to open media" (code 4) on the
    // throttled link. That is the aborted request, not a dead stream: a
    // recovery would fetch the position the user just left.
    audio.error = { code: 4 };
    audio.emit("error");
    audio.emit("stalled");
    expect(dispatched("stream-playback-error")).toEqual([]);
    expect(seekRequests()).toEqual([
      { path: "Albums/song.mp3", time: 40, playing: false },
    ]);

    // The app has supplied the new source, and the browser now reports the
    // same aborted request again while the new one crawls. Recovering it
    // would fetch the old position and drop the source that was asked for.
    await rerender({
      audioFile: { ...streamFile, url: "/api/audio/stream?token=new" },
    });
    await Promise.resolve();
    audio.emit("loadstart");
    audio.readyState = 0;
    audio.error = { code: 4 };
    audio.emit("error");
    expect(dispatched("stream-playback-error")).toEqual([]);
    expect(audio.src).toBe("/api/audio/stream?token=new");

    // A dead source with data already decoded is a real failure again.
    audio.readyState = 2;
    audio.error = { code: 3 };
    audio.emit("error");
    expect(dispatched("stream-playback-error")).toHaveLength(1);
  });

  it("keeps the track position while the restart waits for its source", async () => {
    const { component, container } = await render(Player, {
      props: {
        audioFile: {
          ...audioFile,
          url: "/api/audio/stream?token=old",
          originalName: "Albums/song.mp3",
          mode: "stream",
        },
      },
    });
    const audio = currentAudio();
    audio.duration = 100;
    audio.emit("loadedmetadata");
    audio.networkState = 2;

    component.seekToTime(40);
    await tick();

    // The token round-trip can take seconds on a throttled link. The bar must
    // stay at the seek position and say it is loading instead of collapsing
    // as if the player had failed.
    const bar = /** @type {HTMLElement} */ (
      container.querySelector(".progress")
    );
    expect(bar.style.width).toBe("40%");
    expect(bar.classList.contains("reloading")).toBe(true);
    expect(container.textContent).toContain("loading…");
  });

  it("logs the released source's error without recovering from it", async () => {
    const { component, container } = await render(Player, {
      props: {
        audioFile: {
          ...audioFile,
          url: "/api/audio/stream?token=old",
          originalName: "Albums/song.mp3",
          mode: "stream",
        },
      },
    });
    const audio = currentAudio();
    audio.duration = 100;
    audio.emit("loadedmetadata");
    audio.networkState = 2;
    component.seekToTime(40);
    await tick();

    // Firefox reports the dropped request after `emptied`. It is expected and
    // must not start a recovery that fetches the old position.
    audio.error = { code: 4 };
    audio.emit("error");
    expect(dispatched("stream-playback-error")).toEqual([]);
    expect(
      /** @type {HTMLElement} */ (
        container.querySelector(".progress")
      ).classList.contains("reloading"),
    ).toBe(true);
  });

  it("asks for a restart again on every play while the source never loads", async () => {
    const { component, rerender } = render(Player, {
      props: {
        audioFile: {
          ...audioFile,
          url: "/api/audio/stream?token=old",
          originalName: "Albums/song.mp3",
          mode: "stream",
        },
      },
    });
    component.onStreamSeekRequest((request) => seekRequestCalls.push(request));
    const audio = currentAudio();
    audio.duration = 100;
    audio.emit("loadedmetadata");
    audio.networkState = 2;
    component.seekToTime(40);
    await tick();

    // The app answered, but this source never starts loading. Selecting the
    // same file again is what recovers it in the browser and the file browser
    // offers no way to, so pressing play has to ask again.
    await rerender({
      audioFile: {
        ...audioFile,
        url: "/api/audio/stream?token=new",
        originalName: "Albums/song.mp3",
        mode: "stream",
      },
    });
    await tick();
    const before = seekRequests().length;
    await fireEvent.click(screen.getByTitle("Play"));
    expect(seekRequests()).toHaveLength(before + 1);
    expect(seekRequests().at(-1)).toMatchObject({ time: 40, playing: true });
  });

  it("still reports a failure after the app answered a restart", async () => {
    const { component, rerender } = render(Player, {
      props: {
        audioFile: {
          ...audioFile,
          url: "/api/audio/stream?token=old",
          originalName: "Albums/song.mp3",
          mode: "stream",
        },
      },
    });
    component.onStreamSeekRequest((request) => seekRequestCalls.push(request));
    const audio = currentAudio();
    audio.duration = 100;
    audio.emit("loadedmetadata");
    audio.networkState = 2;
    component.seekToTime(40);
    await tick();

    await rerender({
      audioFile: {
        ...audioFile,
        url: "/api/audio/stream?token=new",
        originalName: "Albums/song.mp3",
        mode: "stream",
      },
    });
    await Promise.resolve();

    // The request the seek dropped can report its abort late, so the restart
    // window stays open while the element is still on the source the app
    // supplied; that error belongs to the request, not to the file.
    audio.error = { code: 4 };
    audio.emit("error");
    expect(dispatched("stream-playback-error")).toEqual([]);

    // Past the wait the source is simply dead, and that must reach the app.
    // Treating every later "not supported" as the dropped request's abort left
    // the player dead for that track with no way back, since selecting another
    // file was the only escape.
    vi.setSystemTime(new Date(Date.now() + 60_000));
    audio.error = { code: 4 };
    audio.emit("error");
    expect(dispatched("stream-playback-error")).toHaveLength(1);
  });

  it("restarts on seek and play even when the element reports not loading", async () => {
    const { component } = await render(Player, {
      props: {
        audioFile: {
          ...audioFile,
          url: "/api/audio/stream?token=old",
          originalName: "Albums/song.mp3",
          mode: "stream",
        },
      },
    });
    component.onStreamSeekRequest((request) => seekRequestCalls.push(request));
    const audio = currentAudio();
    audio.duration = 100;
    audio.emit("loadedmetadata");
    audio.networkState = 2;
    component.seekToTime(40);
    await tick();

    // After the dropped request reports its error, the element can say it is
    // not loading while it still has no source. Neither action may become a
    // no-op there.
    audio.networkState = 0;
    audio.duration = 0;
    component.seekToTime(10);
    expect(seekRequests().at(-1)).toMatchObject({ time: 10 });

    component.togglePlay();
    await tick();
    expect(seekRequests().at(-1)).toMatchObject({ time: 10, playing: true });
    expect(audio.play).not.toHaveBeenCalled();
  });

  it("moves the progress bar during a restart the app has not answered", async () => {
    const { component } = render(Player, {
      props: {
        audioFile: {
          ...audioFile,
          url: "/api/audio/stream?token=old",
          originalName: "Albums/song.mp3",
          mode: "stream",
        },
      },
    });
    component.onStreamSeekRequest((request) => seekRequestCalls.push(request));
    const audio = currentAudio();
    audio.duration = 100;
    audio.emit("loadedmetadata");
    audio.networkState = 2;
    // The restart cleared the source, so the element reports no src.
    audio.getAttribute = () => null;

    component.seekToTime(30);
    await tick();

    // A try-again supersedes the pending request with the new position.
    component.seekToTime(45);
    await tick();
    expect(seekRequests().map((request) => request.time)).toEqual([30, 45]);
  });

  it("clamps a seek to the track duration", () => {
    const ontimeupdate = vi.fn();
    const { component } = render(Player, {
      props: { audioFile, ontimeupdate },
    });
    const audio = currentAudio();
    audio.duration = 100;
    audio.readyState = 4; /* HAVE_ENOUGH_DATA */
    audio.emit("loadedmetadata");

    component.seekToTime(999);

    expect(audio.currentTime).toBe(100);
    expect(ontimeupdate).toHaveBeenCalledWith(100);
  });

  it("performs a seek requested before the metadata loads", async () => {
    const ontimeupdate = vi.fn();
    const { component } = render(Player, {
      props: { audioFile, ontimeupdate },
    });
    const audio = currentAudio();
    await tick();

    // The duration is still unknown, so the seek is queued.
    expect(component.seekToTime(42)).toBe(true);
    expect(audio.currentTime).toBe(0);

    audio.duration = 100;
    audio.readyState = 4; /* HAVE_ENOUGH_DATA */
    audio.emit("loadedmetadata");
    await tick();

    expect(audio.currentTime).toBe(42);
    expect(audio.play).toHaveBeenCalled();
    expect(ontimeupdate).toHaveBeenCalledWith(42);
  });

  it("refuses to seek without a file", () => {
    const { component } = render(Player, { props: { audioFile: null } });

    expect(component.seekToTime(10)).toBe(false);
  });

  it("stops playback and clears the track", async () => {
    const { component } = render(Player, { props: { audioFile } });
    const audio = currentAudio();
    await fireEvent.click(screen.getByTitle("Play"));
    audio.currentTime = 40;
    audio.duration = 100;
    audio.emit("timeupdate");

    component.stop();

    expect(audio.pause).toHaveBeenCalled();
    expect(audio.src).toBe("");
    expect(audio.load).toHaveBeenCalled();
    expect(component.getCurrentTime()).toBe(0);
    expect(screen.getByText("00:00 / 00:00")).toBeTruthy();
  });

  it("does not seek without a duration or while disabled", async () => {
    const ontimeupdate = vi.fn();
    const { container, unmount } = render(Player, {
      props: { audioFile, ontimeupdate },
    });
    const audio = currentAudio();
    const progress = /** @type {HTMLElement} */ (
      container.querySelector(".progress-bar")
    );

    await fireEvent.click(progress, { clientX: 50 });
    expect(audio.currentTime).toBe(0);
    expect(ontimeupdate).not.toHaveBeenCalled();

    unmount();
    settings.set({ ...originalSettings, enablePlayer: false });
    const disabled = render(Player, { props: { audioFile, ontimeupdate } });
    const disabledAudio = currentAudio();
    disabledAudio.duration = 100;
    disabledAudio.emit("loadedmetadata");

    await fireEvent.click(
      /** @type {HTMLElement} */ (
        disabled.container.querySelector(".progress-bar")
      ),
      { clientX: 50 },
    );

    expect(disabledAudio.currentTime).toBe(0);
    expect(ontimeupdate).not.toHaveBeenCalled();
  });
});

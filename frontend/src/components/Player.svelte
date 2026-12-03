<!-- src/components/Player.svelte -->
<script>
  import { onMount, untrack } from "svelte";
  import { SvelteSet } from "svelte/reactivity";
  import { formatTimeDisplay, settings } from "../utils/index.js";

  /**
   * @typedef {Object} AudioFile
   * @property {string} url
   * @property {string} [name]
   * @property {string} [originalName]
   * @property {string} [type]
   * @property {string} [mode]
   * @property {number} [startTime]
   * @property {boolean} [autoplay]
   * @property {number} [recoveryAttempt]
   */

  /**
   * @typedef {Object} Props
   * @property {AudioFile | null} [audioFile]
   * @property {(time: number) => void} [ontimeupdate]
   */

  /** @type {Props} */
  let { audioFile, ontimeupdate } = $props();

  /** @type {HTMLAudioElement | null} */
  let audio = null;
  // Plain value, not `$state`: the template reads `isPlaying`, which is kept
  // in sync. Playback helpers write `playing` inside event handlers, and a
  // `$state` read there injected the caller into the component's update
  // effects (a cross-component event dispatch then re-ran them in a loop).
  let playing = false;
  let isPlaying = $state(false);
  /** @type {SvelteSet<(detail: { path: string, time: number, playing: boolean }) => void>} */
  const seekRequestListeners = new SvelteSet();

  /**
   * The app subscribes to seek restarts instead of listening on `window`. A
   * DOM event would call back into this component while `seekToTime` is still
   * on the stack, clearing the source a second time and restarting again.
   * @param {(detail: { path: string, time: number, playing: boolean }) => void} listener
   * @returns {() => void}
   */
  function onStreamSeekRequest(listener) {
    seekRequestListeners.add(listener);
    return () => seekRequestListeners.delete(listener);
  }
  let currentTime = $state(0);
  let duration = $state(0);
  let volume = $state(0.05);
  /** @type {number | null} */
  let pendingSeekTime = null;
  // Set the moment a seek restart clears the source until the next source
  // starts loading. An error or stall raised in that window is the abort the
  // restart caused, not a failed stream, and must not be recovered (which
  // would fetch the abandoned position again).
  let restartInFlight = false;
  // Upper bound on that window. The app normally answers in well under a
  // second even on a slow link; past this the answer is not coming.
  const RESTART_WINDOW_MS = 15000;
  // A seek restart cleared the source and the app has not supplied the new one
  // yet. The track is still the same, so the bar keeps its position instead of
  // collapsing and looking like a failed player while the token is fetched.
  let reloading = $state(false);
  // Stays set after the app answers a restart: the browser reports the aborted
  // request *after* it has assigned the new source, and can report it several
  // times while the new request crawls (see `isAbortOfRestart`).
  /** @type {number | null} */
  let restartRequestedAt = null;
  // The source the app supplied for that restart. The window stays open while
  // the element is still on it: an error there can be the dropped request's
  // abort, which browsers report late. Once the element moves to another
  // source, the error belongs to that one.
  /** @type {string | null} */
  let restartWindowSource = null;
  // The element started loading the source the app supplied for that restart.
  // A request it never starts leaves the player exactly where it was: no
  // source it can play and no event to wait for.
  let restartSourceStarted = $state(false);
  let pendingSeekAutoplay = false;
  let shouldAutoPlay = $state(false);
  // Set once the source is loaded and cleared again when a new one starts, so
  // a reload that never reaches `loadedmetadata` can be recovered from.
  let metadataLoaded = false;
  // The last time and play state the browser reported for the source that
  // failed to load, used when it never reported anything at all.
  let lastKnownTime = 0;
  let lastKnownPlaying = false;

  const VOLUME_STORAGE_KEY = "player-volume";

  // Helper function to load saved volume
  function loadSavedVolume() {
    try {
      const saved = localStorage.getItem(VOLUME_STORAGE_KEY);
      if (saved !== null) {
        const parsed = parseFloat(saved);
        // Validate the value is between 0 and 1
        if (!isNaN(parsed) && parsed >= 0 && parsed <= 1) {
          return parsed;
        }
      }
    } catch (err) {
      console.error("[Player] Failed to load volume from localStorage:", err);
    }
    return 0.05; // Default value
  }

  // Helper function to save volume
  /**
   * @param {number} vol
   */
  function saveVolume(vol) {
    try {
      localStorage.setItem(VOLUME_STORAGE_KEY, vol.toString());
    } catch (err) {
      console.error("[Player] Failed to save volume to localStorage:", err);
    }
  }

  // Helper to resolve a URL to an absolute string
  /**
   * @param {string} url
   * @returns {string}
   */
  function resolveUrl(url) {
    try {
      return new URL(url, window.location.href).href;
    } catch {
      return url; // fallback
    }
  }

  onMount(() => {
    volume = loadSavedVolume();
    const player = new Audio();
    audio = player;
    player.volume = volume;

    // A new source taken by the app ends the restart window: from here on an
    // error is a genuine stream failure again.
    player.addEventListener("loadstart", () => {
      /** @type {any} */ (window).__stallLog?.("LOADSTART", {
        attr: player.getAttribute("src"),
        networkState: player.networkState,
      });
      restartInFlight = false;
      restartSourceStarted = true;
    });
    for (const event of ["emptied", "abort", "stalled", "suspend", "playing"]) {
      player.addEventListener(event, () => {
        /** @type {any} */ (window).__stallLog?.(event.toUpperCase(), {
          attr: player.getAttribute("src"),
          networkState: player.networkState,
          readyState: player.readyState,
        });
      });
    }

    // The window a seek restart opens must close on its own. The app normally
    // answers in well under a second even on a slow link; if the answer never
    // comes (stalled or refused), everything below would keep treating this
    // track's errors as "ignored" and the player would stay dead until
    // another file is selected.
    const expireRestartWindow = setInterval(() => {
      if (restartRequestedAt === null) return;
      if (Date.now() - restartRequestedAt < RESTART_WINDOW_MS) return;
      restartInFlight = false;
      reloading = false;
      restartRequestedAt = null;
      restartWindowSource = null;
    }, 1000);

    player.addEventListener("timeupdate", () => {
      currentTime = player.currentTime;
      lastKnownTime = player.currentTime;
      if (ontimeupdate) ontimeupdate(currentTime);

      // Dispatch event for lyrics editor
      const event = new CustomEvent("player-time-update", {
        detail: { time: currentTime },
      });
      window.dispatchEvent(event);
    });

    player.addEventListener("loadedmetadata", () => {
      duration = player.duration;
      metadataLoaded = true;
      const pendingSeek = pendingSeekTime;
      const pendingAutoplay = pendingSeekAutoplay;
      pendingSeekTime = null;
      pendingSeekAutoplay = false;

      if (pendingSeek !== null) {
        // A seek requested before the duration was known (for example a lyric
        // timestamp click on a freshly selected track) runs now. A resume after
        // a metadata write restores the position without forcing playback.
        shouldAutoPlay = false;
        doSeekAndPlay(pendingSeek, pendingAutoplay);
      } else if (shouldAutoPlay) {
        shouldAutoPlay = false;
        player
          .play()
          .then(() => {
            playing = true;
            isPlaying = playing;
          })
          .catch((/** @type {unknown} */ err) => {
            console.error("[Player] Auto-play failed:", err);
            playing = false;
            isPlaying = playing;
          });
      }
    });

    player.addEventListener("ended", () => {
      playing = false;
      isPlaying = playing;
    });

    player.addEventListener("error", () => {
      // TEMP DIAGNOSTICS - remove once the stall is understood.
      /** @type {any} */ (window).__stallLog?.("ERROR", {
        code: player.error?.code,
        attr: player.getAttribute("src"),
        src: player.src,
        currentSrc: player.currentSrc,
        networkState: player.networkState,
        readyState: player.readyState,
        reloading,
        restartInFlight,
        restartRequestedAt,
        restartSourceStarted,
        loadReq: /** @type {any} */ (window).__loadReq,
      });
      console.error("[Player] Audio error:", player.error);
      const code = player.error?.code ?? 0;

      // A source released for a seek restart raises this afterwards (after
      // `emptied` or before it, depending on the engine). It belongs to the
      // request the seek dropped, not to the file, and must neither fail the
      // player nor start a recovery that fetches the old position.
      if (reloading || restartInFlight) {
        console.info(
          "[Player] Audio error (ignored: source released for the seek):",
          code,
        );
        return;
      }
      if (audioFile?.mode !== "stream" || !audioFile.originalName) return;
      if ((audioFile.recoveryAttempt ?? 0) >= 1) return;
      if (isRestartPending() && isRestartWindowOpen()) return;
      if (isAbortOfRestart(player, code)) return;

      // Clearing the source in stop() can also raise an error. That is not a
      // failed stream, so it must not trigger a reload. A restart is past that
      // case, so a dead stream there is still worth one recovery.
      const source = player.getAttribute?.("src") ?? player.src;
      if (!source && restartRequestedAt === null) return;

      // Before any metadata arrived the element has no position, so fall back
      // to what the previous source reported.
      const time = metadataLoaded ? player.currentTime : lastKnownTime;
      const wasPlaying = metadataLoaded ? playing : lastKnownPlaying;

      window.dispatchEvent(
        new CustomEvent("stream-playback-error", {
          detail: {
            path: audioFile.originalName,
            time,
            playing: wasPlaying,
            recoveryAttempt: (audioFile.recoveryAttempt ?? 0) + 1,
          },
        }),
      );
    });

    player.addEventListener("seeked", () => {});

    player.addEventListener("canplay", () => {});

    player.addEventListener("waiting", () => {});

    // Listen for lyrics-seek events (when user clicks on a timestamp/lyric line)
    /**
     * @param {Event} e
     */
    const handleLyricsSeek = (e) => {
      const { time } = /** @type {CustomEvent<{ time: number }>} */ (e).detail;
      seekToTime(time);
    };

    // Listen for get-current-time events (when sync button is pressed)
    /**
     * @param {Event} e
     */
    const handleGetCurrentTime = (e) => {
      const { callback } =
        /** @type {CustomEvent<{ callback?: (time: number) => void }>} */ (e)
          .detail;
      if (callback && typeof callback === "function") {
        // Live read: the stored currentTime is only updated on timeupdate
        // events, so it can be up to one event interval stale here.
        callback(player ? player.currentTime : currentTime);
      }
    };

    // A stream that never reaches `loadedmetadata` does not always raise an
    // error event; Firefox shows it as a stalled request that only ends when
    // the element's load timeout expires. Recover on the first `stalled`
    // instead of waiting for the whole file to trickle in.
    const handleStalled = () => {
      if (restartInFlight) return;
      if (audioFile?.mode !== "stream" || !audioFile.originalName) return;
      if ((audioFile.recoveryAttempt ?? 0) >= 1) return;
      if (metadataLoaded) return;

      window.dispatchEvent(
        new CustomEvent("stream-playback-error", {
          detail: {
            path: audioFile.originalName,
            time: lastKnownTime,
            playing: lastKnownPlaying,
            recoveryAttempt: (audioFile.recoveryAttempt ?? 0) + 1,
          },
        }),
      );
    };

    window.addEventListener("lyrics-seek", handleLyricsSeek);
    window.addEventListener("get-current-time", handleGetCurrentTime);
    player.addEventListener("stalled", handleStalled);

    return () => {
      clearInterval(expireRestartWindow);
      player.pause();
      player.src = "";
      window.removeEventListener("lyrics-seek", handleLyricsSeek);
      window.removeEventListener("get-current-time", handleGetCurrentTime);
      player.removeEventListener("stalled", handleStalled);
    };
  });

  // svelte-ignore non_reactive_update
  async function togglePlay() {
    if (!audio || !audioFile) {
      return;
    }

    const player = audio;
    // A stream without a playable source cannot start: the app owns the token,
    // so Play asks it for a restart at the position on screen instead of
    // reviving an aborted URL the element rejects ("not suitable").
    /** @type {any} */ (window).__stallLog?.("PRESS_PLAY", {
      playing,
      src: player.getAttribute("src"),
      canStart: canStartStream(),
      error: player.error?.code,
      networkState: player.networkState,
    });
    if (!canStartStream()) {
      openRestartWindow();
      reloading = true;
      // Resume where the track stands, not at 0: `lastKnownTime` is updated by
      // every `timeupdate`, and the element knows the position even before the
      // bar has been told about it.
      requestSeekRestart(
        Math.max(lastKnownTime, player.currentTime || 0),
        true,
        true,
      );
      return;
    }
    if (!player.src) {
      player.src = audioFile.url;
    }

    if (playing) {
      player.pause();
      playing = false;
      isPlaying = playing;
      lastKnownPlaying = false;
    } else {
      try {
        await player.play();
        playing = true;
        isPlaying = playing;
        lastKnownPlaying = true;
      } catch (err) {
        console.error("[Player] Playback failed:", err);
        playing = false;
        isPlaying = playing;
      }
    }
  }

  /**
   * Clicking the progress bar is an explicit position request: it moves the
   * track there and does not start or stop playback. While the stream is still
   * loading that jump has to restart the source, or the element would ignore it
   * and keep waiting on the current request.
   * @param {MouseEvent} e
   */
  function seek(e) {
    if (!audio) {
      return;
    }
    const player = audio;
    const target = /** @type {HTMLElement} */ (e.currentTarget);
    const rect = target.getBoundingClientRect();
    const percent = (e.clientX - rect.left) / rect.width;

    // `duration` is unknown until the metadata arrives, so a click before that
    // can only repeat the pending position the app already restarts from.
    if (!duration) {
      return;
    }
    const time = percent * duration;
    /** @type {any} */ (window).__stallLog?.("CLICK_SEEK", {
      percent,
      duration,
      src: player.getAttribute("src"),
      canStart: canStartStream(),
      error: player.error?.code,
      networkState: player.networkState,
      restartPending: isRestartPending(),
    });

    // A restart is the last resort, not the first: it drops the request the
    // browser is holding open, and on a slow link that is what leaves the
    // element refusing every source after it. While the stream has data to
    // move within, a plain jump is enough and costs no request.
    if (!canSeekWithinSource()) {
      restartStreamAt(time, playing);
      return;
    }

    player.currentTime = time;
    if (ontimeupdate) ontimeupdate(time);
  }

  /**
   * @param {Event} e
   */
  function setVolume(e) {
    const input = /** @type {HTMLInputElement} */ (e.target);
    volume = parseFloat(input.value);
    if (audio) audio.volume = volume;
    input.style.setProperty("--fill-percent", `${volume * 100}%`);

    // Save to localStorage
    saveVolume(volume);
  }

  /**
   * Seek to a position and optionally start playback if it is paused.
   * @param {number} timeInSeconds
   * @param {boolean} [autoPlay]
   */
  function doSeekAndPlay(timeInSeconds, autoPlay = true) {
    if (!audio) return;
    const player = audio;
    const targetTime = Math.max(
      0,
      Math.min(timeInSeconds, player.duration || 0),
    );
    player.currentTime = targetTime;
    if (ontimeupdate) ontimeupdate(player.currentTime);

    if (autoPlay && !playing) {
      playing = true; // <-- optimistic update
      isPlaying = true;
      player.play().catch((/** @type {unknown} */ err) => {
        console.error("[Player] Playback failed in seekToTime:", err);
        playing = false; // revert on failure
        isPlaying = false;
      });
    }
  }

  /**
   * The element cannot honour a `currentTime` jump while its current request
   * is still loading; it simply keeps waiting on that request. Returns true in
   * that state, where seeking has to start a new load instead.
   * @returns {boolean}
   */
  /**
   * Whether an error on a just-replaced stream is the abort of a seek restart.
   * The browser reports the aborted request after the app has assigned the new
   * source, and keeps reporting it until that one has data. Recovering it
   * would fetch the position the user left and then drop the source they
   * asked for, which is how a seek on a slow link ended in a stuck player.
   * @param {HTMLAudioElement} player
   * @param {number} code MEDIA_ERR_*
   */
  function isAbortOfRestart(player, code) {
    if (!isRestartWindowOpen()) return false;
    if (code === 4 /* MEDIA_ERR_SRC_NOT_SUPPORTED */) return true;
    return code === 3 /* MEDIA_ERR_DECODE */ && player.readyState < 1;
  }

  function isLoadingRange() {
    if (!audio || audioFile?.mode !== "stream") return false;
    return audio.networkState === 2; /* NETWORK_LOADING */
  }
  /**
   * Whether the element can move its position in place, without the app
   * dropping and re-requesting the stream. It needs a source it has not
   * failed and enough data buffered around the new position: with less, a
   * `currentTime` jump only queues a fetch and the player looks frozen.
   * @returns {boolean}
   */
  function canSeekWithinSource() {
    if (!audio || !audio.getAttribute?.("src")) return false;
    if (audio.error) return false;
    return audio.readyState >= 3; /* HAVE_FUTURE_DATA */
  }
  /**
   * Whether the element holds a stream source it has not rejected. That is
   * narrower than "ready to move": a source can still be loading (which only
   * rules out a `currentTime` jump, see `isLoadingRange`) and is a perfectly
   * good thing to play. A missing source, or one the browser failed (its
   * `error` stays set until a new source is assigned), needs the app's fresh
   * token URL instead.
   * @returns {boolean}
   */
  function hasStreamSource() {
    if (audioFile?.mode !== "stream") return true;
    if (!audio) return false;
    if (!audio.getAttribute?.("src")) return false;
    return !audio.error;
  }

  /**
   * Whether a stream source can start playing. A source the element accepted
   * but never began to load is as dead as a rejected one: `play()` on it fails
   * with "The media resource ... was not suitable", which is what the user hit
   * on a stalled connection. Only asking the app for a new one helps.
   * @returns {boolean}
   */
  function canStartStream() {
    if (!hasStreamSource()) return false;
    if (audioFile?.mode !== "stream") return true;
    // Only a source the app supplied for a restart can be in this state: one
    // assigned before the wait began still loads normally on a slow link.
    if (!isRestartWindowOpen()) return true;
    return restartSourceStarted;
  }

  /**
   * Whether the stream is waiting on a reload the app has not answered yet.
   * A browser reports that as loading, idle or neither with no source, so the
   * network state cannot decide it: no source on a stream is waiting. The app
   * uses this to know whether it still has to supply one.
   * @returns {boolean}
   */
  function isRestartPending() {
    if (audioFile?.mode !== "stream") return false;
    if (!audio?.getAttribute?.("src")) return true;
    // A source that was assigned but never started loading is not playing
    // either: the element is holding a request it never began.
    return !restartSourceStarted;
  }

  /**
   * Open the window for a restart about to be requested.
   */
  function openRestartWindow() {
    restartInFlight = true;
    restartRequestedAt = Date.now();
    restartWindowSource = null;
  }

  /**
   * Whether an error now belongs to the request a seek restart dropped. That
   * is only true while the restart is still unanswered: past the window, or
   * once the app has supplied a source, an error is the track's own again.
   * Treating it as an abort forever would silence every later failure of the
   * track, including the one that would recover it.
   * @returns {boolean}
   */
  function isRestartWindowOpen() {
    if (restartRequestedAt === null) return false;
    const source = audio?.getAttribute?.("src") ?? null;
    // The element is on a different source than the one the app supplied for
    // this restart: whatever it reports now is about that source.
    if (source && restartWindowSource && source !== restartWindowSource) {
      return false;
    }
    return Date.now() - restartRequestedAt < RESTART_WINDOW_MS;
  }

  /**
   * Abort the outstanding stream request and hand the track back to the app to
   * start again at *time*. The same as selecting the file: clearing the source
   * closes the connection, so a slow first chunk cannot keep the player
   * unresponsive. The app owns the audio token, so it mints the new one.
   * @param {number} timeInSeconds
   * @param {boolean} autoPlay
   */
  function restartStreamAt(timeInSeconds, autoPlay) {
    const player = audio;
    if (!player || !audioFile?.originalName) return;

    // The element reports no duration once its source is released, while the
    // track's duration is still known and on screen; trusting the element
    // there would clamp every seek to 0 and make the bar look dead.
    const limit = duration || player.duration;
    const target = Math.max(0, Math.min(timeInSeconds, limit || 0));

    pendingSeekTime = target;
    pendingSeekAutoplay = autoPlay;
    shouldAutoPlay = false;
    lastKnownPlaying = autoPlay;
    // `lastKnownTime` is written before `currentTime` so a feedback loop
    // fails loudly on a non-reactive plain variable instead of spinning on
    // `currentTime`.
    lastKnownTime = target;
    // Move the bar straight away; the metadata of the reloaded source is what
    // would otherwise leave the player looking stuck at the old position.
    currentTime = target;
    if (ontimeupdate) ontimeupdate(target);
    openRestartWindow();
    requestSeekRestart(target, autoPlay, true);
  }

  /**
   * Ask the app (which owns the audio token) to start this track again at
   * *time*.
   * @param {number} time
   * @param {boolean} autoPlay
   * @param {boolean} resetSource clear the current source before asking
   */
  function requestSeekRestart(time, autoPlay, resetSource) {
    if (!audioFile?.originalName) {
      return;
    }
    const path = audioFile.originalName;
    if (resetSource && audio) {
      const player = audio;
      player.pause();
      player.src = "";
      player.load();
      playing = false;
      isPlaying = playing;
      // `duration` is kept: the reloaded source reports it again, and the bar
      // should not disappear while that happens.
      reloading = true;
      metadataLoaded = false;
    }
    lastKnownTime = time;
    currentTime = time;
    if (ontimeupdate) ontimeupdate(time);

    untrack(() => {
      for (const listener of seekRequestListeners) {
        listener({ path, time, playing: autoPlay });
      }
    });
  }

  /**
   * @param {number} timeInSeconds
   * @returns {boolean}
   */
  function seekToTime(timeInSeconds) {
    if (!audio || !audioFile) {
      return false;
    }
    const player = audio;
    // A stream cannot be moved while the element is still attached to a
    // request the browser has given up on: Firefox keeps that `src` until it
    // fails the request, and both a `currentTime` jump and play() on it are
    // rejected as "not suitable". Ask the app for a fresh source whenever the
    // stream is not in a state that can be moved.
    if (!hasStreamSource()) {
      openRestartWindow();
      requestSeekRestart(timeInSeconds, playing || shouldAutoPlay, false);
      return true;
    }

    if (!player.src) {
      player.src = audioFile.url;
      metadataLoaded = false;
    }

    // If the duration is unknown there is nothing to jump to yet: remember the
    // target and let `loadedmetadata` apply it, whether or not data has
    // buffered.
    if (!duration && player.readyState < 1) {
      pendingSeekTime = timeInSeconds;
      pendingSeekAutoplay = true;
      return true;
    }

    // A restart is the last resort, not the first: it drops the request the
    // browser is holding open, and on a slow link that is what leaves the
    // element refusing every source after it. A source that is merely still
    // loading is fine, and data that has buffered can be moved within.
    if (!canSeekWithinSource()) {
      // A lyric/jump seek asks to play; keep the track paused otherwise.
      restartStreamAt(timeInSeconds, playing || shouldAutoPlay);
      return true;
    }

    doSeekAndPlay(timeInSeconds);
    return true;
  }

  /**
   * The audio element, so the app can wait for it to release an aborted source.
   * @returns {HTMLAudioElement | null}
   */
  function getMediaElement() {
    return audio;
  }

  function stop() {
    if (audio) {
      const player = audio;
      player.pause();
      player.src = "";
      player.load();
      playing = false;
      isPlaying = playing;
      currentTime = 0;
      duration = 0;
      reloading = false;
      restartInFlight = false;
      pendingSeekTime = null;
      pendingSeekAutoplay = false;
      metadataLoaded = false;
    }
  }

  // Handle audio file changes – compare absolute URLs
  $effect(() => {
    if (!audioFile?.url || !audio) return;

    const player = audio;
    const newUrl = resolveUrl(audioFile.url);
    const currentUrl = resolveUrl(player.src || "");
    if (currentUrl === newUrl) return;

    const wasPlaying = playing;
    const startTime = Number.isFinite(audioFile.startTime)
      ? /** @type {number} */ (audioFile.startTime)
      : null;
    player.src = audioFile.url; // set with original string (browser will resolve)
    // The app answered the restart, so it is no longer waiting for a source.
    // The dropped request's abort can still be reported, so
    // `restartWindowSource` keeps that error attributed to the request it
    // belongs to rather than to the new source.
    restartInFlight = false;
    reloading = false;
    restartSourceStarted = false;
    if (restartRequestedAt !== null) {
      restartWindowSource = player.getAttribute?.("src") ?? null;
    }
    playing = false;
    isPlaying = playing;
    currentTime = 0;
    duration = 0;
    pendingSeekTime = startTime;
    pendingSeekAutoplay = Boolean(audioFile.autoplay);
    shouldAutoPlay = startTime === null && wasPlaying;
    metadataLoaded = false;
  });

  function getCurrentTime() {
    return currentTime;
  }

  /**
   * Live playback state, used before a metadata write pauses the player.
   * @returns {{ time: number, playing: boolean }}
   */
  function capturePlaybackState() {
    return {
      time: audio ? audio.currentTime : currentTime,
      playing,
    };
  }

  /**
   * @param {WheelEvent} e
   */
  function handleVolumeScroll(e) {
    if (!$settings.enablePlayer) return;

    e.preventDefault(); // Prevent page scrolling

    // Adjust volume by 0.05 per scroll tick
    const delta = e.deltaY > 0 ? -0.05 : 0.05;
    let newVolume = volume + delta;

    // Clamp between 0 and 1
    newVolume = Math.max(0, Math.min(1, newVolume));

    if (newVolume !== volume) {
      volume = newVolume;
      if (audio) audio.volume = volume;

      // Update the input element's value and style
      const volumeInput = /** @type {HTMLInputElement} */ (e.currentTarget);
      volumeInput.value = String(volume);
      volumeInput.style.setProperty("--volume-percent", `${volume * 100}`);

      // Save to localStorage
      saveVolume(volume);
    }
  }

  // Expose functions to parent
  export {
    seekToTime,
    stop,
    getCurrentTime,
    capturePlaybackState,
    togglePlay,
    isLoadingRange,
    isRestartPending,
    getMediaElement,
    onStreamSeekRequest,
  };
</script>

<!-- Template – unchanged -->
<div class="player" class:player-disabled={!$settings.enablePlayer}>
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div
    role="progressbar"
    class="progress-bar"
    onclick={$settings.enablePlayer ? seek : undefined}
  >
    <div
      class="progress"
      class:reloading
      style={`width: ${duration ? (currentTime / duration) * 100 : 0}%`}
    ></div>
  </div>

  <div class="controls">
    <div class="filename" title={audioFile?.name || "No file loaded"}>
      {#if !$settings.enablePlayer}
        <span class="player-disabled-badge">Player Disabled</span>
      {/if}
      {audioFile ? audioFile.name : "No file loaded"}
    </div>

    <button
      class="play-btn"
      class:disabled={!$settings.enablePlayer || !audioFile}
      onclick={$settings.enablePlayer ? togglePlay : undefined}
      disabled={!$settings.enablePlayer || !audioFile}
      title={!$settings.enablePlayer
        ? "Player is disabled in settings"
        : isPlaying
          ? "Pause"
          : "Play"}
    >
      {#if isPlaying}
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
        >
          <rect x="6" y="4" width="4" height="16" />
          <rect x="14" y="4" width="4" height="16" />
        </svg>
      {:else}
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
        >
          <polygon points="5 3 19 12 5 21 5 3" />
        </svg>
      {/if}
    </button>

    <div class="time-volume">
      <div class="time">
        {formatTimeDisplay(currentTime)} / {formatTimeDisplay(duration)}
        {#if reloading}
          <span class="reload-note">loading…</span>
        {/if}
      </div>
      <div class="volume">
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
        >
          <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
        </svg>
        <input
          type="range"
          min="0"
          max="1"
          step="0.01"
          value={volume}
          oninput={$settings.enablePlayer ? setVolume : undefined}
          onwheel={$settings.enablePlayer ? handleVolumeScroll : undefined}
          disabled={!$settings.enablePlayer}
          class="volume-slider"
          class:disabled={!$settings.enablePlayer}
          style={`--volume-percent: ${volume * 100}`}
        />
      </div>
    </div>
  </div>
</div>

<style>
  /* Player Styles */
  .player {
    position: fixed;
    bottom: 0;
    left: 0;
    right: 0;
    background: white;
    border-top: 1px solid #ddd;
    padding: 0 20px;
    z-index: 1000;
  }

  .progress-bar {
    height: 3px;
    background: #e0e0e0;
    cursor: pointer;
  }

  .progress {
    height: 100%;
    background: var(--color-primary);
    width: 0%;
    transition: width 0.1s;
  }

  /* The source is being fetched again after a seek: keep the position, show
     that work is happening instead of looking like a failed player. */
  .progress.reloading {
    background: color-mix(in srgb, var(--color-primary) 55%, transparent);
  }

  .reload-note {
    margin-left: 6px;
    opacity: 0.7;
    font-size: 12px;
  }

  .controls {
    display: flex;
    align-items: center;
    justify-content: space-between;
    height: 60px;
  }

  .filename {
    flex: 1;
    font-size: 14px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    padding-right: 10px;
  }

  .play-btn {
    width: 40px;
    height: 40px;
    border-radius: 50%;
    background: var(--color-primary);
    border: none;
    color: white;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: background 0.2s;
  }

  .play-btn:hover {
    background: var(--color-primary-focus);
  }

  .play-btn:disabled {
    background: #ccc;
    cursor: not-allowed;
  }

  .time-volume {
    flex: 1;
    text-align: right;
    font-size: 13px;
    color: #666;
    padding-left: 10px;
  }

  .time {
    margin-bottom: 4px;
  }

  .volume {
    display: flex;
    align-items: center;
    gap: 8px;
    justify-content: flex-end;
  }

  .volume-slider {
    width: 80px;
    height: 4px;
    background: #e0e0e0;
    border-radius: 2px;
    outline: none;
    appearance: none;
    position: relative;
  }

  /* Webkit browsers (Chrome, Safari, Edge) */
  .volume-slider::-webkit-slider-runnable-track {
    width: 100%;
    height: 4px;
    background: linear-gradient(
      to right,
      var(--color-primary) calc(1% * var(--volume-percent, 30)),
      #e0e0e8 0
    );
    border-radius: 2px;
  }

  .volume-slider::-webkit-slider-thumb {
    -webkit-appearance: none;
    width: 12px;
    height: 12px;
    border-radius: 2px;
    background: var(--color-primary);
    cursor: pointer;
    margin-top: -4px;
    border: none;
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.2);
  }

  /* Firefox */
  .volume-slider::-moz-range-track {
    width: 100%;
    height: 4px;
    background: #e0e0e0;
    border-radius: 2px;
  }

  .volume-slider::-moz-range-progress {
    background: var(--color-primary);
    height: 4px;
    border-radius: 2px;
  }

  .volume-slider::-moz-range-thumb {
    width: 12px;
    height: 12px;
    border-radius: 2px;
    background: var(--color-primary);
    cursor: pointer;
    border: none;
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.2);
  }

  /* For Webkit browsers, set the CSS variable on the input element */
  input[type="range"].volume-slider {
    --volume-percent: 30;
    /* Default - will be overridden by inline style */
  }

  .player-disabled-badge {
    background: #888;
    color: white;
    font-size: 10px;
    padding: 2px 6px;
    border-radius: 4px;
    margin-right: 8px;
    text-transform: uppercase;
  }

  .player-disabled .progress-bar {
    cursor: not-allowed;
    opacity: 0.5;
  }

  .player-disabled .progress {
    background: #888;
  }

  .play-btn.disabled {
    background: #ccc;
    cursor: not-allowed;
  }

  .volume-slider.disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  /* Dark mode player styles */
  :global(body.dark) .player {
    background: #2d2d2d;
    border-top-color: #444;
  }

  :global(body.dark) .progress-bar {
    background: #444;
  }

  :global(body.dark) .progress {
    background: var(
      --color-primary-dark
    ); /* Slightly lighter orange for dark mode */
  }

  :global(body.dark) .filename {
    color: #e0e0e0;
  }

  :global(body.dark) .play-btn {
    background: var(--color-primary-dark);
    color: #1e1e1e; /* Dark text on orange button for contrast */
  }

  :global(body.dark) .play-btn:hover:not(:disabled) {
    background: var(--color-primary-dark-focus);
  }

  :global(body.dark) .play-btn:disabled {
    background: #444;
    color: #666;
    opacity: 0.5;
  }

  :global(body.dark) .time-volume {
    color: #b0b0b0;
  }

  :global(body.dark) .time {
    color: #b0b0b0;
  }

  :global(body.dark) .volume-slider {
    background: #444;
  }

  /* Webkit browsers (Chrome, Safari, Edge) dark mode */
  :global(body.dark) .volume-slider::-webkit-slider-runnable-track {
    background: linear-gradient(
      to right,
      var(--color-primary-dark) calc(1% * var(--volume-percent, 30)),
      #444 0
    );
  }

  :global(body.dark) .volume-slider::-webkit-slider-thumb {
    background: var(--color-primary-dark);
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.4);
  }

  /* Firefox dark mode */
  :global(body.dark) .volume-slider::-moz-range-track {
    background: #444;
  }

  :global(body.dark) .volume-slider::-moz-range-progress {
    background: var(--color-primary-dark);
  }

  :global(body.dark) .volume-slider::-moz-range-thumb {
    background: var(--color-primary-dark);
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.4);
  }

  :global(body.dark) .player-disabled-badge {
    background: #666;
    color: #ccc;
  }

  :global(body.dark) .player-disabled .progress {
    background: #666;
  }
</style>

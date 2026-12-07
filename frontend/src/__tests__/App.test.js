import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/svelte";
import { get } from "svelte/store";
import { tick } from "svelte";

import App from "../App.svelte";
import {
  authToken,
  isAuthenticated,
  tokenExpiry,
} from "../stores/auth.store.js";
import { contextMenu, renamingPath } from "../stores/context.store.js";
import { theme } from "../stores/theme.store.js";
import { toast } from "../stores/toast.store.js";
import { dismiss, upload } from "../stores/upload.store.js";
import { settings } from "../utils/settings.utils.js";
import { treeRowId } from "../utils/tree.utils.js";

const startDropMock = vi.hoisted(() => vi.fn());

vi.mock("../utils/index.js", async (importOriginal) => {
  const actual = /** @type {Record<string, unknown>} */ (
    await importOriginal()
  );
  return { ...actual, startDrop: startDropMock };
});

const initialSettings = structuredClone(get(settings));

// jsdom does not implement these; keep them installed for the whole file so
// component teardown still works after each test.
Object.defineProperty(Element.prototype, "scrollIntoView", {
  configurable: true,
  value: vi.fn(),
});
Object.defineProperty(HTMLMediaElement.prototype, "pause", {
  configurable: true,
  value: vi.fn(),
});
let objectUrlCount = 0;
Object.defineProperty(URL, "createObjectURL", {
  configurable: true,
  value: vi.fn(() => `blob:test-${++objectUrlCount}`),
});
Object.defineProperty(URL, "revokeObjectURL", {
  configurable: true,
  value: vi.fn(),
});

/**
 * Minimal stand-in for the browser audio element. Tests that exercise stream
 * loading need to inspect the src the player selected and emit metadata events.
 */
class FakeStreamAudio {
  /** @type {FakeStreamAudio[]} */
  static instances = [];

  constructor() {
    this.src = "";
    this.currentTime = 0;
    this.duration = 0;
    this.volume = 1;
    this.readyState = 0;
    /** Media element network state; 2 is NETWORK_LOADING. */
    this.networkState = 0;
    /** Attributes set on the element, so a cleared source can be told apart. */
    /** @type {Record<string, string>} */
    this.attributes = {};
    /** @type {{ code: number } | null} */
    this.error = null;
    this.play = vi.fn().mockResolvedValue(undefined);
    this.pause = vi.fn();
    this.load = vi.fn();
    /** @type {Map<string, (() => void)[]>} */
    this.listeners = new Map();
    FakeStreamAudio.instances.push(this);
    // A single "source" on the element, as in the browser: writing `src`
    // assigns the attribute, and clearing it removes it. The player tells a
    // released source apart from an assigned one through that attribute.
    const self = this;
    Object.defineProperty(this, "src", {
      get() {
        return self.attributes.src ?? "";
      },
      set(/** @type {string} */ value) {
        if (value) self.attributes.src = value;
        else delete self.attributes.src;
      },
      enumerable: true,
      configurable: true,
    });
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

  /** @param {string} type */
  emit(type) {
    for (const listener of this.listeners.get(type) ?? []) listener();
  }

  /**
   * @param {string} name
   * @returns {string | null}
   */
  getAttribute(name) {
    return this.attributes[name] ?? null;
  }

  /** @param {string} name */
  removeAttribute(name) {
    delete this.attributes[name];
  }
}

function useFakeAudio() {
  FakeStreamAudio.instances = [];
  vi.stubGlobal("Audio", FakeStreamAudio);
}

/**
 * @returns {FakeStreamAudio}
 */
function currentStreamAudio() {
  const audio = FakeStreamAudio.instances.at(-1);
  if (!audio) throw new Error("Audio element was not created");
  return audio;
}

const metadata = {
  title: "Song",
  album: "Album",
  artist: "Artist",
  albumArtist: "Album Artist",
  trackNumber: 3,
  diskNumber: 1,
  date: "2024",
  genre: "Rock",
  releaseType: "Album",
  composer: "Composer",
  comment: "Note",
  description: "Details",
  lyrics: "[00:01.00]line one",
  unsyncedLyrics: "line one",
  picture: null,
  hasPicture: true,
  customFields: {},
  otherFields: {},
  readOnly: false,
  supported: true,
  format: "mp3",
};

/**
 * @typedef {Object} TreeItem
 * @property {string} name
 * @property {string} path
 * @property {string} type
 * @property {string} [file_type]
 * @property {number} [size]
 * @property {TreeItem[]} [children]
 * @property {boolean} [has_children]
 */

/**
 * @returns {TreeItem[]}
 */
function makeTree() {
  return [
    {
      name: "Albums",
      path: "Albums",
      type: "directory",
      children: [
        {
          name: "cover.jpg",
          path: "Albums/cover.jpg",
          type: "file",
          file_type: "image",
          size: 12,
        },
        {
          name: "notes.txt",
          path: "Albums/notes.txt",
          type: "file",
          file_type: "text",
          size: 5,
        },
        {
          name: "readme.pdf",
          path: "Albums/readme.pdf",
          type: "file",
          file_type: "other",
          size: 8,
        },
        {
          name: "song.mp3",
          path: "Albums/song.mp3",
          type: "file",
          file_type: "audio",
          size: 20,
        },
      ],
    },
    {
      name: "loose.flac",
      path: "loose.flac",
      type: "file",
      file_type: "audio",
      size: 30,
    },
  ];
}

/**
 * @param {unknown} body
 * @param {{ status?: number, contentType?: string }} [options]
 */
function makeResponse(
  body,
  { status = 200, contentType = "application/json" } = {},
) {
  const text =
    typeof body === "string"
      ? body
      : body instanceof Blob
        ? ""
        : JSON.stringify(body);
  /** @type {Record<string, string>} */
  const headers = { "content-type": contentType };

  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status >= 200 && status < 300 ? "OK" : "Error",
    headers: {
      /** @param {string} name */
      get: (name) => headers[name.toLowerCase()] ?? null,
    },
    json: async () => body,
    text: async () => text,
    blob: async () =>
      body instanceof Blob ? body : new Blob([text], { type: contentType }),
  };
}

/**
 * @param {string | URL | Request} input
 * @returns {string}
 */
function urlOf(input) {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

/** @type {ReturnType<typeof vi.fn>} */
let fetchMock;
/** @type {() => unknown} */
let filesReply;
/** @type {Record<string, unknown>} */
let apiOverrides;

/**
 * @param {string} url
 */
function callsTo(url) {
  return fetchMock.mock.calls.filter(([input]) => urlOf(input) === url);
}

/**
 * @param {string} prefix
 */
function callsStartingWith(prefix) {
  return fetchMock.mock.calls.filter(([input]) =>
    urlOf(input).startsWith(prefix),
  );
}

/**
 * Requests for the library root. Loading the tree now means one root fetch
 * plus per-folder fetches, so a test that counts "tree loads" counts these.
 */
function rootDirectoryCalls() {
  return fetchMock.mock.calls.filter(
    ([input]) =>
      urlOf(input) === "/api/files/dir" ||
      urlOf(input) === "/api/files/dir?path=",
  );
}

/** @type {{ results: unknown[], truncated: boolean } | null} */
let searchReply = null;

/**
 * The lazy endpoint serves one folder. Derive it from the same fixture tree so
 * every existing test keeps its full hierarchy.
 * @param {string} folderPath
 * @returns {unknown}
 */
function makeDirectoryReply(folderPath) {
  /**
   * @param {TreeItem[]} nodes
   * @param {string} path
   * @returns {TreeItem | null}
   */
  function find(nodes, path) {
    for (const node of nodes) {
      if (node.path === path) return node;
      const found = find(node.children ?? [], path);
      if (found) return found;
    }
    return null;
  }

  const tree = makeTree();
  const folder = folderPath ? find(tree, folderPath) : null;
  const entries = folder ? (folder.children ?? []) : tree;
  if (folderPath && !folder) {
    return makeResponse({ error: "Folder not found" }, { status: 404 });
  }

  // Match the backend: directory entries have no children until fetched.
  // Every entry in this fixture is served at any depth, so a nested node still
  // renders with children.
  /** @param {TreeItem[]} nodes @returns {TreeItem[]} */
  const stripAll = (nodes) => nodes.map(strip);
  /** @param {TreeItem} entry @returns {TreeItem} */
  const strip = (entry) =>
    entry.type === "directory"
      ? {
          ...entry,
          children: stripAll(entry.children ?? []),
          has_children: !!entry.children?.length,
        }
      : entry;
  const stripped = stripAll(folderPath ? entries : tree);

  return makeResponse({
    path: folderPath,
    entries: stripped,
    folder_count: stripped.filter((entry) => entry.type === "directory").length,
    file_count: stripped.filter((entry) => entry.type === "file").length,
    file_size: 0,
  });
}

/**
 * Serve *tree* from the lazy directory endpoint as well, for tests that build
 * their own fixture instead of `makeTree()`.
 * @param {TreeItem[]} tree
 */
/** @type {TreeItem[] | null} */
let treeOverride = null;

/**
 * Serve *tree* from the lazy directory endpoint, for tests that build their own
 * fixture instead of `makeTree()`. The override is cleared in `beforeEach`.
 * @param {TreeItem[]} tree
 */
function useTree(tree) {
  filesReply = () => makeResponse(tree);
  treeOverride = tree;
}

/**
 * Children of one folder in a synthetic tree.
 * @param {TreeItem[]} nodes
 * @param {string} path
 * @returns {TreeItem[] | null}
 */
function childrenOf(nodes, path) {
  for (const node of nodes) {
    if (node.path === path) return node.children ?? [];
    if (node.type !== "directory") continue;
    const found = childrenOf(node.children ?? [], path);
    if (found) return found;
  }
  return null;
}

/**
 * @param {string} folderPath
 * @returns {unknown}
 */
function makeOverrideReply(folderPath) {
  const tree = treeOverride ?? [];
  const entries = folderPath ? childrenOf(tree, folderPath) : tree;
  if (!entries) {
    return makeResponse({ error: "Folder not found" }, { status: 404 });
  }
  return makeResponse({
    path: folderPath,
    // Match the backend: directories come back without children and only
    // signal whether expanding is worthwhile.
    entries: entries.map((entry) =>
      entry.type === "directory"
        ? {
            ...entry,
            children: undefined,
            has_children: !!entry.children?.length,
          }
        : entry,
    ),
    folder_count: entries.filter((entry) => entry.type === "directory").length,
    file_count: entries.filter((entry) => entry.type === "file").length,
    file_size: 0,
  });
}

/**
 * @param {string} url
 * @returns {string}
 */
function directoryPathOf(url) {
  const query = url.split("?")[1] ?? "";
  return new URLSearchParams(query).get("path") ?? "";
}

/**
 * Stub covering every lazy folder request, plus the old full tree.
 */
function stubApi() {
  /**
   * Default replies; an override in `apiOverrides` wins instead of patching
   * this table.
   * @param {string} url
   */
  const handleRequest = (url) => {
    if (url === "/api/files") return filesReply();
    if (url.startsWith("/api/files/dir")) {
      return treeOverride
        ? makeOverrideReply(directoryPathOf(url))
        : makeDirectoryReply(directoryPathOf(url));
    }
    if (url.startsWith("/api/files/search?")) {
      return makeResponse(searchReply ?? { results: [], truncated: false });
    }
    if (url === "/api/addons") {
      return makeResponse({ fetchers: [] });
    }
    if (url.startsWith("/api/logs?")) {
      return makeResponse({ logs: [] });
    }
    if (url.startsWith("/api/version")) {
      return makeResponse({
        current_version: "v1.1.0",
        git_sha: "abc1234",
        update_available: false,
        max_upload_bytes: 1000,
      });
    }
    if (url.startsWith("/api/metadata?")) {
      return makeResponse(metadata);
    }
    if (url.startsWith("/api/audio?")) {
      return makeResponse(new Blob(["audio"], { type: "audio/mpeg" }), {
        contentType: "audio/mpeg",
      });
    }
    if (url.startsWith("/api/image?")) {
      return makeResponse(new Blob(["image"], { type: "image/png" }), {
        contentType: "image/png",
      });
    }
    if (url.startsWith("/api/text?")) {
      return makeResponse({ content: "line one" });
    }
    if (url === "/api/mkdir") {
      return makeResponse({ path: "New Folder" });
    }
    if (url === "/api/delete") {
      return makeResponse({ success: true });
    }
    if (url === "/api/move") {
      return makeResponse({ success: true });
    }

    return makeResponse({ error: "Not found" }, { status: 404 });
  };

  fetchMock = vi.fn(
    (
      /** @type {string | URL | Request} */ input,
      /** @type {any} */ options,
    ) => {
      const url = urlOf(input);

      // An override is either a ready response or a function, so a test can
      // change state (a rename, a folder being created) when the call arrives.
      const override = apiOverrides[url];
      if (override) {
        return Promise.resolve(
          typeof override === "function" ? override(options) : override,
        );
      }
      return Promise.resolve(handleRequest(url));
    },
  );
  vi.stubGlobal("fetch", fetchMock);
}

/**
 * @param {import("@testing-library/svelte").RenderResult<typeof App>} view
 * @param {string} path
 * @returns {HTMLElement}
 */
function node(view, path) {
  const element =
    view.container.querySelector(`[data-file-path="${path}"]`) ??
    view.container.querySelector(`[data-folder-path="${path}"]`);

  if (!element) throw new Error(`Missing tree node: ${path}`);

  return /** @type {HTMLElement} */ (element);
}

async function renderAuthenticated() {
  const view = render(App);
  await waitFor(() => expect(rootDirectoryCalls()).toHaveLength(1));
  await waitFor(() =>
    expect(view.container.querySelector(".file-tree-container")).toBeTruthy(),
  );
  return view;
}

describe("App", () => {
  beforeEach(() => {
    settings.set(structuredClone(initialSettings));
    toast.clear();
    dismiss();
    renamingPath.set(null);
    authToken.set(null);
    tokenExpiry.set(null);
    isAuthenticated.set(false);
    localStorage.clear();
    theme.set("light");
    vi.clearAllMocks();
    FakeStreamAudio.instances = [];
    startDropMock.mockResolvedValue(undefined);
    filesReply = () => makeResponse(makeTree());
    apiOverrides = {};
    treeOverride = null;
    searchReply = null;
    stubApi();
  });

  afterEach(() => {
    // Restore spies before dropping fake timers: restoring a spy that wrapped
    // the fake setTimeout would otherwise put the fake back on the global.
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.className = "";
    document.querySelector('link[rel="icon"][type="image/svg+xml"]')?.remove();
  });

  it("shows the login screen when unauthenticated", () => {
    render(App);

    expect(screen.getByRole("heading", { name: "Login" })).toBeTruthy();
    expect(screen.getByLabelText("Username")).toBeTruthy();
    expect(screen.queryByText("File Browser")).toBeNull();
  });

  it("loads and renders the tree after authentication", async () => {
    isAuthenticated.set(true);
    const view = await renderAuthenticated();

    expect(screen.getByText("File Browser")).toBeTruthy();
    expect(node(view, "Albums")).toBeTruthy();
    expect(node(view, "loose.flac")).toBeTruthy();
    expect(screen.queryByText("No music files found")).toBeNull();
  });

  it("clears a pending selection scroll when unmounted", async () => {
    isAuthenticated.set(true);
    const view = await renderAuthenticated();

    vi.useFakeTimers();
    const setSpy = vi.spyOn(globalThis, "setTimeout");
    const clearSpy = vi.spyOn(globalThis, "clearTimeout");

    // Selecting a row schedules a delayed scroll (a 50 ms timer, and possibly
    // a retry chain afterwards).
    await fireEvent.click(node(view, "loose.flac"));

    const scrollTimerIds = setSpy.mock.results
      .filter((_, index) => setSpy.mock.calls[index][1] === 50)
      .map((result) => result.value);
    expect(scrollTimerIds.length).toBeGreaterThan(0);

    // Unmounting must cancel it; otherwise it can fire after the DOM is gone.
    view.unmount();
    expect(clearSpy).toHaveBeenCalledWith(
      scrollTimerIds[scrollTimerIds.length - 1],
    );
  });

  it("scrolls the file tree with the wheel while an item is dragged", async () => {
    isAuthenticated.set(true);
    const view = await renderAuthenticated();
    // The scroll container is the panel itself; .file-tree-container has no
    // overflow.
    const container = /** @type {HTMLElement} */ (
      view.container.querySelector(".file-tree-panel")
    );
    let scrollTop = 0;
    Object.defineProperty(container, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (value) => {
        scrollTop = value;
      },
    });
    Object.defineProperty(container, "clientHeight", {
      configurable: true,
      value: 400,
    });
    Object.defineProperty(container, "scrollHeight", {
      configurable: true,
      value: 1200,
    });

    // Without a drag the page keeps its normal scrolling behaviour.
    await fireEvent.wheel(container, { deltaY: 120 });
    expect(container.scrollTop).toBe(0);

    // Internal moves are pointer-driven so the browser never enters a native
    // drag session (Firefox drops wheel events for the whole session).
    await fireEvent.pointerDown(node(view, "loose.flac"), {
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      clientX: 20,
      clientY: 20,
    });
    await fireEvent.pointerMove(window, {
      pointerId: 1,
      pointerType: "mouse",
      buttons: 1,
      clientX: 20,
      clientY: 30,
    });
    expect(document.querySelector(".tree-drag-ghost")).not.toBeNull();

    // The wheel can be dispatched at any element while the item is held; the
    // window-level handler takes over and scrolls the tree.
    await fireEvent.wheel(window, { deltaY: 120 });
    expect(container.scrollTop).toBe(120);

    await fireEvent.wheel(container, { deltaY: 60 });
    expect(container.scrollTop).toBe(180);

    await fireEvent.pointerUp(container, {
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      clientX: 20,
      clientY: 30,
    });
    expect(document.querySelector(".tree-drag-ghost")).toBeNull();
    await fireEvent.wheel(window, { deltaY: 40 });

    expect(container.scrollTop).toBe(180);
  });

  it("moves a tree item onto a folder with a pointer drag", async () => {
    isAuthenticated.set(true);
    const view = await renderAuthenticated();

    await fireEvent.pointerDown(node(view, "loose.flac"), {
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      clientX: 20,
      clientY: 20,
    });
    await fireEvent.pointerMove(window, {
      pointerId: 1,
      pointerType: "mouse",
      buttons: 1,
      clientX: 30,
      clientY: 30,
    });
    await fireEvent.pointerMove(node(view, "Albums"), {
      pointerId: 1,
      pointerType: "mouse",
      buttons: 1,
      clientX: 60,
      clientY: 60,
    });
    await fireEvent.pointerUp(node(view, "Albums"), {
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      clientX: 60,
      clientY: 60,
    });

    await waitFor(() => expect(callsTo("/api/move")).toHaveLength(1));
    expect(callsTo("/api/move")[0][1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({ source: "loose.flac", destination: "Albums" }),
    });
  });

  it("renames a file that was dragged into a folder", async () => {
    // A drag is not a click, so before this nothing was selected or focused
    // after dropping a file: F2 had no target and silently did nothing.
    isAuthenticated.set(true);
    const tree = makeTree();
    useTree(tree);
    apiOverrides["/api/move"] = () => {
      const albums = /** @type {TreeItem} */ (
        tree.find((entry) => entry.path === "Albums")
      );
      const file = /** @type {TreeItem} */ (
        tree.find((entry) => entry.path === "loose.flac")
      );
      albums.children?.push({ ...file, path: "Albums/loose.flac" });
      tree.splice(tree.indexOf(file), 1);
      return makeResponse({ success: true });
    };
    const view = await renderAuthenticated();

    await fireEvent.pointerDown(node(view, "loose.flac"), {
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      clientX: 20,
      clientY: 20,
    });
    await fireEvent.pointerMove(window, {
      pointerId: 1,
      pointerType: "mouse",
      buttons: 1,
      clientX: 30,
      clientY: 30,
    });
    await fireEvent.pointerMove(node(view, "Albums"), {
      pointerId: 1,
      pointerType: "mouse",
      buttons: 1,
      clientX: 60,
      clientY: 60,
    });
    await fireEvent.pointerUp(node(view, "Albums"), {
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      clientX: 60,
      clientY: 60,
    });
    await waitFor(() => expect(callsTo("/api/move")).toHaveLength(1));

    // The keyboard follows the file into its new folder, so F2 renames it
    // instead of doing nothing.
    await waitFor(() =>
      expect(
        view.container.querySelector('[data-file-path="Albums/loose.flac"]'),
      ).toBeTruthy(),
    );
    await fireEvent.keyDown(window, { key: "F2" });
    expect(get(renamingPath)).toBe("Albums/loose.flac");
    renamingPath.set(null);
  });

  it("follows a selected file into its new folder when it is moved", async () => {
    // The selection kept the old path, so F2 aimed at a row that no longer
    // existed and the rename input never appeared.
    isAuthenticated.set(true);
    const tree = makeTree();
    useTree(tree);
    apiOverrides["/api/move"] = () => {
      const albums = /** @type {TreeItem} */ (
        tree.find((entry) => entry.path === "Albums")
      );
      const file = /** @type {TreeItem} */ (
        tree.find((entry) => entry.path === "loose.flac")
      );
      albums.children?.push({ ...file, path: "Albums/loose.flac" });
      tree.splice(tree.indexOf(file), 1);
      return makeResponse({ success: true });
    };
    const view = await renderAuthenticated();

    // Select it first, as a click before dragging does.
    await fireEvent.click(node(view, "loose.flac"));
    await tick();

    await fireEvent.pointerDown(node(view, "loose.flac"), {
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      clientX: 20,
      clientY: 20,
    });
    await fireEvent.pointerMove(window, {
      pointerId: 1,
      pointerType: "mouse",
      buttons: 1,
      clientX: 30,
      clientY: 30,
    });
    await fireEvent.pointerMove(node(view, "Albums"), {
      pointerId: 1,
      pointerType: "mouse",
      buttons: 1,
      clientX: 60,
      clientY: 60,
    });
    await fireEvent.pointerUp(node(view, "Albums"), {
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      clientX: 60,
      clientY: 60,
    });
    await waitFor(() => expect(callsTo("/api/move")).toHaveLength(1));

    // The moved row is the one that keeps the selection.
    await waitFor(() =>
      expect(
        view.container.querySelector(
          '[data-file-path="Albums/loose.flac"].file.selected',
        ),
      ).toBeTruthy(),
    );
    await fireEvent.keyDown(window, { key: "F2" });
    expect(get(renamingPath)).toBe("Albums/loose.flac");
    renamingPath.set(null);
  });

  it("opens the row's menu with Shift+F10 and focuses the first item", async () => {
    // Reported in Firefox: the menu opened but nothing was focused, so the
    // arrows did nothing and Tab (which closes the menu) was the only way out.
    isAuthenticated.set(true);
    const view = await renderAuthenticated();
    const row = node(view, "loose.flac");
    row.focus();

    await fireEvent.keyDown(row, { key: "F10", shiftKey: true });
    await tick();

    expect(get(contextMenu)).toMatchObject({
      isOpen: true,
      mode: "keyboard",
    });
    const first = screen.getByRole("menuitem", { name: "Rename" });
    expect(document.activeElement).toBe(first);

    // The arrows work straight away, without another key or a timer.
    const menu = /** @type {HTMLElement} */ (
      document.querySelector(".context-menu")
    );
    await fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement).not.toBe(first);
  });

  it("opens the row's menu with Alt+Enter", async () => {
    // The reliable key: Firefox cannot be stopped from showing its own menu on
    // Shift+F10, so Alt+Enter is the one documented as primary.
    isAuthenticated.set(true);
    const view = await renderAuthenticated();
    const row = node(view, "loose.flac");
    row.focus();

    await fireEvent.keyDown(row, { key: "Enter", altKey: true });
    await tick();

    expect(get(contextMenu)).toMatchObject({ isOpen: true, mode: "keyboard" });
    expect(document.activeElement).toBe(
      screen.getByRole("menuitem", { name: "Rename" }),
    );
  });

  it("opens the cursor row's menu from the tree panel with Alt+Enter", async () => {
    isAuthenticated.set(true);
    const view = await renderAuthenticated();
    // The tree element is the panel's focus stop when no row holds one; its
    // keys are routed with the cursor row's path.
    const tree = /** @type {HTMLElement} */ (
      view.container.querySelector(".file-tree")
    );
    tree.focus();

    await fireEvent.keyDown(tree, { key: "Enter", altKey: true });
    await tick();

    expect(get(contextMenu).isOpen).toBe(true);
  });

  it("closes the context menu and keeps F2 working after a copy", async () => {
    // Copy was the one menu action that neither closed the menu nor kept the
    // item selected. The open menu made `isOverlayOpen()` true, so F2 was
    // swallowed until the menu was dismissed by hand.
    isAuthenticated.set(true);
    apiOverrides["/api/copy"] = makeResponse({ success: true });
    const view = await renderAuthenticated();

    await fireEvent.contextMenu(node(view, "loose.flac"), {
      clientX: 10,
      clientY: 10,
    });
    await fireEvent.click(screen.getByText("Copy"));
    await waitFor(() => expect(callsTo("/api/copy")).toHaveLength(1));

    expect(get(contextMenu).isOpen).toBe(false);
    await fireEvent.keyDown(window, { key: "F2" });
    expect(get(renamingPath)).toBe("loose.flac");
    renamingPath.set(null);
  });

  it("closes the context menu and keeps F2 working after copying a folder", async () => {
    isAuthenticated.set(true);
    apiOverrides["/api/copy"] = makeResponse({ success: true });
    const view = await renderAuthenticated();

    await fireEvent.contextMenu(node(view, "Albums"), {
      clientX: 10,
      clientY: 10,
    });
    await fireEvent.click(screen.getByText("Copy"));
    await waitFor(() => expect(callsTo("/api/copy")).toHaveLength(1));

    expect(get(contextMenu).isOpen).toBe(false);
    await fireEvent.keyDown(window, { key: "F2" });
    expect(get(renamingPath)).toBe("Albums");
    renamingPath.set(null);
  });

  it("keeps the selection and the keyboard on the same row when a fresh copy is dragged", async () => {
    // Copying leaves the original selected. Dragging the new copy away must not
    // move F2/Delete onto the copy while the original stays highlighted.
    isAuthenticated.set(true);
    const tree = makeTree();
    const albums = /** @type {TreeItem} */ (
      tree.find((entry) => entry.path === "Albums")
    );
    useTree(tree);
    apiOverrides["/api/copy"] = () => {
      tree.push({
        name: "loose (1).flac",
        path: "loose (1).flac",
        type: "file",
        file_type: "audio",
        size: 30,
      });
      return makeResponse({ success: true });
    };
    apiOverrides["/api/move"] = () => {
      const copy = /** @type {TreeItem} */ (
        tree.find((entry) => entry.path === "loose (1).flac")
      );
      albums.children?.push({ ...copy, path: "Albums/loose (1).flac" });
      tree.splice(tree.indexOf(copy), 1);
      return makeResponse({ success: true });
    };
    const view = await renderAuthenticated();

    await fireEvent.contextMenu(node(view, "loose.flac"), {
      clientX: 10,
      clientY: 10,
    });
    await fireEvent.click(screen.getByText("Copy"));
    await waitFor(() => expect(callsTo("/api/copy")).toHaveLength(1));
    await waitFor(() => expect(node(view, "loose (1).flac")).toBeTruthy());

    // Drag the copy into Albums without selecting it first.
    await fireEvent.pointerDown(node(view, "loose (1).flac"), {
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      clientX: 20,
      clientY: 20,
    });
    await fireEvent.pointerMove(window, {
      pointerId: 1,
      pointerType: "mouse",
      buttons: 1,
      clientX: 30,
      clientY: 30,
    });
    await fireEvent.pointerMove(node(view, "Albums"), {
      pointerId: 1,
      pointerType: "mouse",
      buttons: 1,
      clientX: 60,
      clientY: 60,
    });
    await fireEvent.pointerUp(node(view, "Albums"), {
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      clientX: 60,
      clientY: 60,
    });
    await waitFor(() => expect(callsTo("/api/move")).toHaveLength(1));
    await tick();

    // The visible selection (the original) is what F2 acts on.
    expect(
      view.container
        .querySelector(".file.selected")
        ?.getAttribute("data-file-path"),
    ).toBe("loose.flac");
    await fireEvent.keyDown(window, { key: "F2" });
    expect(get(renamingPath)).toBe("loose.flac");
    renamingPath.set(null);
  });

  it("warns instead of moving when an item is dropped on itself", async () => {
    isAuthenticated.set(true);
    const view = await renderAuthenticated();
    const file = node(view, "loose.flac");

    await fireEvent.pointerDown(file, {
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      clientX: 20,
      clientY: 20,
    });
    await fireEvent.pointerMove(window, {
      pointerId: 1,
      pointerType: "mouse",
      buttons: 1,
      clientX: 30,
      clientY: 30,
    });
    await fireEvent.pointerMove(file, {
      pointerId: 1,
      pointerType: "mouse",
      buttons: 1,
      clientX: 20,
      clientY: 20,
    });
    await fireEvent.pointerUp(file, {
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      clientX: 20,
      clientY: 20,
    });

    expect(
      await screen.findByText("Cannot move an item into itself"),
    ).toBeTruthy();
    expect(callsTo("/api/move")).toHaveLength(0);
  });

  it("moves an item to the root when dropped on the File Browser header", async () => {
    isAuthenticated.set(true);
    const view = await renderAuthenticated();
    await fireEvent.click(node(view, "Albums"));
    const song = await waitFor(() => node(view, "Albums/song.mp3"));
    const header = /** @type {HTMLElement} */ (
      view.container.querySelector(".panel-header")
    );

    await fireEvent.pointerDown(song, {
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      clientX: 20,
      clientY: 40,
    });
    await fireEvent.pointerMove(window, {
      pointerId: 1,
      pointerType: "mouse",
      buttons: 1,
      clientX: 30,
      clientY: 50,
    });
    await fireEvent.pointerMove(header, {
      pointerId: 1,
      pointerType: "mouse",
      buttons: 1,
      clientX: 60,
      clientY: 10,
    });
    await fireEvent.pointerUp(header, {
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      clientX: 60,
      clientY: 10,
    });

    await waitFor(() => expect(callsTo("/api/move")).toHaveLength(1));
    expect(callsTo("/api/move")[0][1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({ source: "Albums/song.mp3", destination: "" }),
    });
  });

  it("auto-scrolls the tree when a dragged item nears the bottom edge", async () => {
    isAuthenticated.set(true);
    const view = await renderAuthenticated();
    const container = /** @type {HTMLElement} */ (
      view.container.querySelector(".file-tree-panel")
    );
    let scrollTop = 200;
    Object.defineProperty(container, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (value) => {
        scrollTop = value;
      },
    });
    Object.defineProperty(container, "clientHeight", {
      configurable: true,
      value: 400,
    });
    Object.defineProperty(container, "scrollHeight", {
      configurable: true,
      value: 1200,
    });
    Object.defineProperty(container, "getBoundingClientRect", {
      configurable: true,
      value: () => ({
        top: 0,
        bottom: 400,
        left: 0,
        right: 300,
        width: 300,
        height: 400,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }),
    });

    await fireEvent.pointerDown(node(view, "loose.flac"), {
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      clientX: 20,
      clientY: 20,
    });
    await fireEvent.pointerMove(window, {
      pointerId: 1,
      pointerType: "mouse",
      buttons: 1,
      clientX: 30,
      clientY: 30,
    });
    await fireEvent.pointerMove(window, {
      pointerId: 1,
      pointerType: "mouse",
      buttons: 1,
      clientX: 30,
      clientY: 395,
    });

    await waitFor(() => expect(container.scrollTop).toBeGreaterThan(200));

    await fireEvent.pointerUp(window, {
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      clientX: 30,
      clientY: 395,
    });
  });

  it("leaves the wheel alone when the tree cannot scroll", async () => {
    isAuthenticated.set(true);
    const view = await renderAuthenticated();
    const container = /** @type {HTMLElement} */ (
      view.container.querySelector(".file-tree-panel")
    );
    Object.defineProperty(container, "clientHeight", {
      configurable: true,
      value: 400,
    });
    Object.defineProperty(container, "scrollHeight", {
      configurable: true,
      value: 400,
    });

    await fireEvent.pointerDown(node(view, "loose.flac"), {
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      clientX: 20,
      clientY: 20,
    });
    await fireEvent.pointerMove(window, {
      pointerId: 1,
      pointerType: "mouse",
      buttons: 1,
      clientX: 20,
      clientY: 30,
    });
    const wheel = new WheelEvent("wheel", {
      deltaY: 120,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(wheel);

    expect(wheel.defaultPrevented).toBe(false);
  });

  it("shows an empty library state", async () => {
    isAuthenticated.set(true);
    filesReply = () => makeResponse(makeTree());
    apiOverrides["/api/files/dir"] = makeResponse({
      path: "",
      entries: [],
      folder_count: 0,
      file_count: 0,
      file_size: 0,
    });

    render(App);

    expect(await screen.findByText("No music files found")).toBeTruthy();
    expect(rootDirectoryCalls()).toHaveLength(1);

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(rootDirectoryCalls()).toHaveLength(1);
  });

  it("reports a tree load failure and retries", async () => {
    isAuthenticated.set(true);
    let attempts = 0;
    apiOverrides["/api/files/dir"] = makeResponse({
      path: "",
      entries: [],
      folder_count: 0,
      file_count: 0,
      file_size: 0,
    });
    const originalFetch = () => {
      attempts += 1;
      return attempts === 1
        ? makeResponse("Library unavailable", {
            status: 500,
            contentType: "text/plain",
          })
        : makeDirectoryReply("");
    };
    fetchMock.mockImplementation(
      (/** @type {string | URL | Request} */ input) => {
        const url = urlOf(input);
        if (url.startsWith("/api/files/dir")) {
          return Promise.resolve(originalFetch());
        }
        return Promise.resolve(
          makeResponse({ error: "Not found" }, { status: 404 }),
        );
      },
    );

    const view = render(App);

    expect(await screen.findByText("Failed to load files")).toBeTruthy();
    expect(screen.getByText("Library unavailable")).toBeTruthy();

    await fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => expect(node(view, "loose.flac")).toBeTruthy());
    expect(rootDirectoryCalls()).toHaveLength(2);
  });

  it("filters the tree by search and clears it", async () => {
    isAuthenticated.set(true);
    searchReply = {
      results: [
        {
          name: "loose.flac",
          path: "loose.flac",
          type: "file",
          file_type: "audio",
          size: 30,
          parents: [],
        },
      ],
      truncated: false,
    };
    const view = await renderAuthenticated();
    const search = /** @type {HTMLInputElement} */ (
      screen.getByPlaceholderText(/Search files/)
    );

    await fireEvent.input(search, { target: { value: "loose" } });
    await fireEvent.keyDown(search, { key: "Enter" });

    await waitFor(() =>
      expect(callsStartingWith("/api/files/search?")).toHaveLength(1),
    );
    await waitFor(() => expect(node(view, "loose.flac")).toBeTruthy());
    expect(
      view.container.querySelector('[data-folder-path="Albums"]'),
    ).toBeNull();

    await fireEvent.click(screen.getByTitle("Clear search"));

    await waitFor(() => expect(node(view, "Albums")).toBeTruthy());
    expect(search.value).toBe("");
  });

  it("searches the whole library and expands the folders above a hit", async () => {
    isAuthenticated.set(true);
    searchReply = {
      results: [
        {
          name: "song.mp3",
          path: "Albums/song.mp3",
          type: "file",
          file_type: "audio",
          size: 20,
          parents: ["Albums"],
        },
      ],
      truncated: false,
    };
    const view = await renderAuthenticated();
    const search = /** @type {HTMLInputElement} */ (
      screen.getByPlaceholderText(/Search files/)
    );

    // Albums starts collapsed; the hit must still be reachable.
    await fireEvent.input(search, { target: { value: "song" } });
    await fireEvent.keyDown(search, { key: "Enter" });

    await waitFor(() => expect(node(view, "Albums/song.mp3")).toBeTruthy());
    expect(callsStartingWith("/api/files/dir?path=Albums")).toHaveLength(1);
  });

  it("does not search on a single character", async () => {
    isAuthenticated.set(true);
    await renderAuthenticated();
    const search = /** @type {HTMLInputElement} */ (
      screen.getByPlaceholderText(/Search files/)
    );

    await fireEvent.input(search, { target: { value: "s" } });
    // Longer than the debounce: still no request for a short query.
    await new Promise((resolve) => setTimeout(resolve, 500));

    expect(callsStartingWith("/api/files/search?")).toHaveLength(0);
  });

  it("waits for a pause in typing before searching", async () => {
    isAuthenticated.set(true);
    searchReply = { results: [], truncated: false };
    await renderAuthenticated();
    const search = /** @type {HTMLInputElement} */ (
      screen.getByPlaceholderText(/Search files/)
    );

    await fireEvent.input(search, { target: { value: "son" } });
    await fireEvent.input(search, { target: { value: "song" } });
    await fireEvent.input(search, { target: { value: "songs" } });

    // Nothing sent while the user is still typing.
    expect(callsStartingWith("/api/files/search?")).toHaveLength(0);

    await waitFor(
      () => expect(callsStartingWith("/api/files/search?")).toHaveLength(1),
      { timeout: 2000 },
    );
    expect(callsStartingWith("/api/files/search?")[0][0]).toContain("q=songs");
  });

  it("searching does not permanently expand the tree", async () => {
    isAuthenticated.set(true);
    searchReply = {
      results: [
        {
          name: "song.mp3",
          path: "Albums/song.mp3",
          type: "file",
          file_type: "audio",
          size: 20,
          parents: ["Albums"],
        },
      ],
      truncated: false,
    };
    const view = await renderAuthenticated();
    const search = /** @type {HTMLInputElement} */ (
      screen.getByPlaceholderText(/Search files/)
    );

    await fireEvent.input(search, { target: { value: "song" } });
    await fireEvent.keyDown(search, { key: "Enter" });
    await waitFor(() => expect(node(view, "Albums/song.mp3")).toBeTruthy());

    await fireEvent.click(screen.getByTitle("Clear search"));

    // The folder is closed again: opening it was only for the search view.
    await waitFor(() => expect(node(view, "Albums")).toBeTruthy());
    expect(
      view.container.querySelector('[data-file-path="Albums/song.mp3"]'),
    ).toBeNull();
  });

  it("says no matches instead of an empty library during a search", async () => {
    isAuthenticated.set(true);
    searchReply = { results: [], truncated: false };
    await renderAuthenticated();
    const search = /** @type {HTMLInputElement} */ (
      screen.getByPlaceholderText(/Search files/)
    );

    await fireEvent.input(search, { target: { value: "nothing-here" } });
    await fireEvent.keyDown(search, { key: "Enter" });

    expect(
      await screen.findByText('No matches for "nothing-here"'),
    ).toBeTruthy();
    expect(screen.queryByText("No music files found")).toBeNull();
  });

  it("clears the search with Escape", async () => {
    isAuthenticated.set(true);
    await renderAuthenticated();
    const search = /** @type {HTMLInputElement} */ (
      screen.getByPlaceholderText(/Search files/)
    );

    await fireEvent.input(search, { target: { value: "loose" } });
    await fireEvent.keyDown(search, { key: "Escape" });

    await waitFor(() => expect(search.value).toBe(""));
  });

  it("routes selected files to the metadata, image and text viewers", async () => {
    isAuthenticated.set(true);
    const view = await renderAuthenticated();

    await fireEvent.click(node(view, "Albums"));
    await fireEvent.click(node(view, "Albums/song.mp3"));

    expect(
      await screen.findByRole("heading", { name: "Metadata Editor" }),
    ).toBeTruthy();
    expect(await screen.findByDisplayValue("Song")).toBeTruthy();
    expect(callsStartingWith("/api/audio?path=Albums%2Fsong.mp3")).toHaveLength(
      1,
    );

    await fireEvent.click(node(view, "Albums/cover.jpg"));

    expect(
      await screen.findByRole("heading", { name: "Image Viewer" }),
    ).toBeTruthy();
    expect(await screen.findByRole("img", { name: "cover.jpg" })).toBeTruthy();

    await fireEvent.click(node(view, "Albums/notes.txt"));

    expect(
      await screen.findByRole("heading", { name: "Text Editor" }),
    ).toBeTruthy();
    expect(await screen.findByDisplayValue("line one")).toBeTruthy();
  });

  it("routes an unsupported file to the read-only editor", async () => {
    isAuthenticated.set(true);
    const view = await renderAuthenticated();

    await fireEvent.click(node(view, "Albums"));
    await fireEvent.click(node(view, "Albums/readme.pdf"));

    expect(
      await screen.findByRole("heading", { name: "File Info (read-only)" }),
    ).toBeTruthy();
    expect(await screen.findByDisplayValue("Song")).toBeTruthy();
  });

  it("opens the folder overview for a selected folder", async () => {
    isAuthenticated.set(true);
    const view = await renderAuthenticated();

    await fireEvent.click(node(view, "Albums"));

    expect(
      await screen.findByRole("heading", { name: "Folder Overview" }),
    ).toBeTruthy();
    expect(
      screen.queryByText("All files have selected metadata fields"),
    ).toBeNull();

    await fireEvent.click(screen.getByTitle("Toggle folder metadata overview"));

    expect(
      await screen.findByText("All files have selected metadata fields"),
    ).toBeTruthy();
  });

  it("creates a root folder and refreshes the tree", async () => {
    isAuthenticated.set(true);
    await renderAuthenticated();

    await fireEvent.click(screen.getByRole("button", { name: "New Folder" }));

    await waitFor(() => expect(callsTo("/api/mkdir")).toHaveLength(1));
    expect(callsTo("/api/mkdir")[0][1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({ path: "New Folder" }),
    });
    expect(await screen.findByText("Folder created: New Folder")).toBeTruthy();
    expect(rootDirectoryCalls()).toHaveLength(2);
  });

  it("renames and deletes the selected item with the keyboard", async () => {
    isAuthenticated.set(true);
    const view = await renderAuthenticated();

    await fireEvent.click(node(view, "loose.flac"));
    await screen.findByRole("heading", { name: "Metadata Editor" });

    await fireEvent.keyDown(window, { key: "F2" });
    expect(get(renamingPath)).toBe("loose.flac");

    renamingPath.set(null);
    await fireEvent.keyDown(window, { key: "Delete" });

    await waitFor(() => expect(callsTo("/api/delete")).toHaveLength(1));
    expect(callsTo("/api/delete")[0][1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({ path: "loose.flac" }),
    });
  });

  it("ignores Delete when the setting is off", async () => {
    isAuthenticated.set(true);
    settings.update((current) => ({ ...current, allowDeleteKey: false }));
    const view = await renderAuthenticated();

    await fireEvent.click(node(view, "loose.flac"));
    await screen.findByRole("heading", { name: "Metadata Editor" });
    await fireEvent.keyDown(window, { key: "Delete" });

    expect(callsTo("/api/delete")).toHaveLength(0);
  });

  it("never deletes the file for a Delete pressed in the right panel", async () => {
    isAuthenticated.set(true);
    const view = await renderAuthenticated();

    await fireEvent.click(node(view, "loose.flac"));
    await screen.findByRole("heading", { name: "Metadata Editor" });

    // Focus can end up on the editor container itself (not a text field) after
    // a tag is removed; plain Delete must not escalate to deleting the file.
    const editor = /** @type {HTMLElement | null} */ (
      view.container.querySelector(".right-panel .metadata-editor")
    );
    expect(editor).toBeTruthy();
    editor?.focus();
    await fireEvent.keyDown(editor ?? window, { key: "Delete", bubbles: true });
    await tick();

    expect(callsTo("/api/delete")).toHaveLength(0);
  });

  it("accepts the delete key in the panel context", async () => {
    isAuthenticated.set(true);
    const view = await renderAuthenticated();

    await fireEvent.click(node(view, "loose.flac"));
    await screen.findByRole("heading", { name: "Metadata Editor" });
    await fireEvent.keyDown(node(view, "loose.flac"), { key: "Delete" });

    await waitFor(() => expect(callsTo("/api/delete")).toHaveLength(1));
  });

  describe("tree keyboard navigation", () => {
    /**
     * A tree with two folders, so cursor movement has margins. Folders are
     * first and files last, both sorted by name.
     * @returns {TreeItem[]}
     */
    function keyboardTree() {
      return [
        {
          name: "Albums",
          path: "Albums",
          type: "directory",
          children: [
            {
              name: "inner.mp3",
              path: "Albums/inner.mp3",
              type: "file",
              file_type: "audio",
              size: 10,
            },
          ],
        },
        {
          name: "2020",
          path: "2020",
          type: "directory",
          children: [
            {
              name: "late.mp3",
              path: "2020/late.mp3",
              type: "file",
              file_type: "audio",
              size: 20,
            },
          ],
        },
        {
          name: "Charlie.flac",
          path: "Charlie.flac",
          type: "file",
          file_type: "audio",
          size: 30,
        },
        {
          name: "Zulu.flac",
          path: "Zulu.flac",
          type: "file",
          file_type: "audio",
          size: 40,
        },
      ];
    }

    /** @type {import("@testing-library/svelte").RenderResult<typeof App>} */
    let view;

    /**
     * @param {string} path
     * @returns {HTMLElement}
     */
    function row(path) {
      return node(view, path);
    }

    /**
     * The rendered rows, top to bottom, by path.
     * @returns {string[]}
     */
    function visiblePaths() {
      return [
        ...view.container.querySelectorAll(
          ".file-tree-container .file, .file-tree-container .directory",
        ),
      ].map((element) => {
        const row = /** @type {HTMLElement} */ (element);
        return (
          row.getAttribute("data-file-path") ??
          row.getAttribute("data-folder-path") ??
          ""
        );
      });
    }

    /** The row the app currently marks as the keyboard cursor. */
    function cursorPath() {
      const row = document.querySelector(".file-tree-container .cursor");
      if (!row) return null;
      return (
        row.getAttribute("data-file-path") ??
        row.getAttribute("data-folder-path")
      );
    }

    /**
     * Put the keyboard in the tree, as a press on it does.
     */
    async function enterTree() {
      fireEvent.pointerDown(/** @type {HTMLElement} */ (treeElement()), {
        bubbles: true,
      });
      await tick();
    }

    /**
     * The tree element itself: the ARIA tree, which owns the cursor and the
     * keys pressed on it.
     * @returns {Element}
     */
    function treeElement() {
      const tree = view.container.querySelector(".file-tree");
      if (!tree) throw new Error("the tree is not rendered");
      return tree;
    }

    /**
     * Press a key on the tree. Keys act on the app's cursor row, so this
     * presses on the tree itself exactly like a focused row would forward them.
     * @param {string} key
     * @param {{ ctrlKey?: boolean }} [init]
     */
    async function pressKey(key, init = {}) {
      fireEvent.keyDown(/** @type {HTMLElement} */ (treeElement()), {
        key,
        bubbles: true,
        ...init,
      });
      await tick();
    }

    beforeEach(() => {
      isAuthenticated.set(true);
    });

    it("keeps the cursor off the selection until Enter opens a file", async () => {
      useTree(keyboardTree());
      view = await renderAuthenticated();
      await enterTree();

      // Home starts at the top row; the cursor moves without selecting.
      await pressKey("Home");
      expect(visiblePaths()[0]).toBe("2020");
      expect(cursorPath()).toBe("2020");
      await pressKey("ArrowDown");
      expect(cursorPath()).toBe("Albums");
      expect(
        screen.queryByRole("heading", { name: "Metadata Editor" }),
      ).toBeNull();
      expect(callsStartingWith("/api/metadata?")).toHaveLength(0);

      await pressKey("End");
      await waitFor(() => expect(cursorPath()).toBe("Zulu.flac"));

      await pressKey("Enter");
      expect(
        await screen.findByRole("heading", { name: "Metadata Editor" }),
      ).toBeTruthy();
      await waitFor(() =>
        expect(callsStartingWith("/api/metadata?path=Zulu.flac")).toHaveLength(
          1,
        ),
      );
    });

    it("keeps distinct row ids for non-ASCII folder names", async () => {
      // Every character of these names is non-alphanumeric, so a sanitiser
      // that maps each one to "-" gives several folders the same DOM id and
      // the focused row no longer matches the cursor: ArrowDown then appears
      // to stall on whichever row happens to hold that id.
      const names = [
        "Zero Boys",
        "きくお",
        "そこに鳴る",
        "ゆよゆっぺ",
        "オカメP",
        "ピノキオピー",
        "ミドリ",
      ];
      useTree(
        names.map((name) => ({
          name,
          path: name,
          type: "directory",
          children: [],
        })),
      );
      view = await renderAuthenticated();
      await enterTree();
      await pressKey("Home");

      const ids = names.map((name) =>
        document
          .querySelector(`[data-folder-path="${name}"]`)
          ?.getAttribute("id"),
      );
      expect(new Set(ids).size).toBe(names.length);

      // Walk the whole list; focus must follow the cursor on every step.
      for (const name of names.slice(1)) {
        await pressKey("ArrowDown");
        expect(cursorPath()).toBe(name);
        expect(document.activeElement?.getAttribute("id")).toBe(
          treeRowId(name),
        );
      }
    });

    it("renames a folder created in the root from the header button", async () => {
      // Creating a folder selects it, so F2 must act on it too. It used to act
      // on the cursor row from before, renaming an unrelated folder.
      const tree = keyboardTree();
      useTree(tree);
      view = await renderAuthenticated();
      await enterTree();
      await pressKey("Home");
      await pressKey("ArrowDown");
      expect(cursorPath()).toBe("Albums");

      tree.push({
        name: "New Folder",
        path: "New Folder",
        type: "directory",
        children: [],
      });
      apiOverrides["/api/mkdir"] = makeResponse({ path: "New Folder" });
      // The header button creates in the library root.
      await fireEvent.click(screen.getByRole("button", { name: "New Folder" }));
      await screen.findByText(/Folder created/);
      // Wait for the create to settle: its refresh is what moves the cursor.
      await waitFor(() => expect(cursorPath()).toBe("New Folder"));

      await fireEvent.keyDown(window, { key: "F2" });
      expect(get(renamingPath)).toBe("New Folder");
      renamingPath.set(null);
    });

    it("renames a folder created inside another folder", async () => {
      const tree = keyboardTree();
      useTree(tree);
      view = await renderAuthenticated();
      await enterTree();
      await pressKey("Home");
      await pressKey("ArrowDown");
      expect(cursorPath()).toBe("Albums");

      const albums = /** @type {TreeItem} */ (
        tree.find((entry) => entry.path === "Albums")
      );
      apiOverrides["/api/mkdir"] = () => {
        albums.children?.push({
          name: "New Folder",
          path: "Albums/New Folder",
          type: "directory",
          children: [],
        });
        return makeResponse({ path: "Albums/New Folder" });
      };
      await fireEvent.contextMenu(row("Albums"), {
        clientX: 10,
        clientY: 10,
      });
      await fireEvent.click(screen.getByText("Create folder"));
      await screen.findByText(/Folder created: Albums\/New Folder/);
      await waitFor(() => expect(cursorPath()).toBe("Albums/New Folder"));

      await fireEvent.keyDown(window, { key: "F2" });
      expect(get(renamingPath)).toBe("Albums/New Folder");
      renamingPath.set(null);
    });

    it("does not show a renamed folder's files in a new folder with the same name", async () => {
      // The lazy tree caches children by path. Renaming A to B used to leave
      // A's children in the cache, so a new empty folder that reused the name
      // A rendered the files of the folder that was now called B.
      /** @type {TreeItem[]} */
      const tree = [
        {
          name: "A",
          path: "A",
          type: "directory",
          children: [
            {
              name: "a.mp3",
              path: "A/a.mp3",
              type: "file",
              file_type: "audio",
              size: 10,
            },
          ],
        },
        {
          name: "Zulu.flac",
          path: "Zulu.flac",
          type: "file",
          file_type: "audio",
          size: 40,
        },
      ];
      useTree(tree);
      apiOverrides["/api/rename"] = (
        /** @type {{ body: string }} */ options,
      ) => {
        const { oldPath, newName } = JSON.parse(options.body);
        const item = tree.find((entry) => entry.path === oldPath);
        if (item) {
          // Replace the children instead of mutating them: the mock serves
          // these objects by reference, so editing them in place would also
          // repath the stale cache entry this test is about.
          item.children = item.children?.map((child) => ({
            ...child,
            path: `${newName}/${child.name}`,
          }));
          item.name = newName;
          item.path = newName;
        }
        return makeResponse({ success: true, newPath: newName });
      };

      view = await renderAuthenticated();
      await enterTree();
      await pressKey("Home");
      expect(cursorPath()).toBe("A");

      // Load A's children: this is the cache entry the bug reused.
      await pressKey("ArrowRight");
      expect(await screen.findByText("a.mp3")).toBeTruthy();

      // Rename A to B.
      await fireEvent.keyDown(window, { key: "F2" });
      let input = screen.getByDisplayValue("A");
      await fireEvent.input(input, { target: { value: "B" } });
      await fireEvent.keyDown(input, { key: "Enter" });
      await waitFor(() => expect(callsTo("/api/rename")).toHaveLength(1));
      expect(await screen.findByText("Renamed successfully")).toBeTruthy();

      // Create a folder in the root and give it the vacated name A.
      apiOverrides["/api/mkdir"] = () => {
        tree.push({
          name: "New Folder",
          path: "New Folder",
          type: "directory",
          children: [],
        });
        return makeResponse({ path: "New Folder" });
      };
      await fireEvent.click(screen.getByRole("button", { name: "New Folder" }));
      await waitFor(() => expect(cursorPath()).toBe("New Folder"));

      await fireEvent.keyDown(window, { key: "F2" });
      input = screen.getByDisplayValue("New Folder");
      await fireEvent.input(input, { target: { value: "A" } });
      await fireEvent.keyDown(input, { key: "Enter" });
      await waitFor(() => expect(callsTo("/api/rename")).toHaveLength(2));
      await waitFor(() =>
        expect(
          view.container.querySelector('[data-folder-path="A"]'),
        ).toBeTruthy(),
      );

      // The new A is empty. Expanding it must not resurrect the files of the
      // folder that is now called B from the cache entry for the old A.
      await fireEvent.click(row("A"));
      await tick();
      const newFolder = row("A");
      expect(newFolder.getAttribute("aria-expanded")).toBe("true");
      expect(newFolder.parentElement?.querySelector(".file")).toBeNull();
    });

    it("starts from the selection and clamps at both ends", async () => {
      useTree(keyboardTree());
      view = await renderAuthenticated();
      await fireEvent.click(row("Albums"));
      await enterTree();

      await pressKey("ArrowUp");
      expect(cursorPath()).toBe("2020");

      await pressKey("Home");
      expect(cursorPath()).toBe("2020");

      await pressKey("End");
      await waitFor(() => expect(cursorPath()).toBe("Zulu.flac"));
      await pressKey("ArrowDown");
      expect(cursorPath()).toBe("Zulu.flac");
    });

    it("expands and collapses folders with the arrow keys", async () => {
      useTree(keyboardTree());
      view = await renderAuthenticated();
      await enterTree();
      await pressKey("Home");
      expect(cursorPath()).toBe("2020");
      // "2020" sorts first; move onto "Albums".
      await pressKey("ArrowDown");
      expect(cursorPath()).toBe("Albums");

      // Folders start collapsed; Right opens the cursor's folder.
      await pressKey("ArrowRight");
      expect(await screen.findByText("inner.mp3")).toBeTruthy();
      await waitFor(() =>
        expect(callsStartingWith("/api/files/dir?path=Albums")).toHaveLength(1),
      );

      // A second Right descends into the first child.
      await pressKey("ArrowRight");
      expect(cursorPath()).toBe("Albums/inner.mp3");

      // Left goes back to the parent, then collapses it.
      await pressKey("ArrowLeft");
      expect(cursorPath()).toBe("Albums");
      await pressKey("ArrowLeft");
      expect(screen.queryByText("inner.mp3")).toBeNull();

      // Space belongs to the player, not the tree: it must not reopen it.
      await pressKey(" ");
      expect(screen.queryByText("inner.mp3")).toBeNull();
    });

    it("exposes the flat rows as an ARIA tree", async () => {
      // Screen readers need the tree structure the keyboard model already has:
      // a tree owning the cursor through aria-activedescendant, treeitem rows
      // with their depth, and a leaf that reports no aria-expanded at all.
      useTree(keyboardTree());
      view = await renderAuthenticated();
      await enterTree();

      const tree = treeElement();
      expect(tree.getAttribute("role")).toBe("tree");
      const topLevel = visiblePaths();
      expect(tree.getAttribute("aria-label")).toBe("Music library");

      const albums = row("Albums");
      expect(albums.getAttribute("role")).toBe("treeitem");
      expect(albums.getAttribute("aria-level")).toBe("1");
      expect(albums.getAttribute("aria-expanded")).toBe("false");
      expect(albums.getAttribute("aria-setsize")).toBe(String(topLevel.length));
      expect(albums.getAttribute("aria-posinset")).toBe(
        String(topLevel.indexOf("Albums") + 1),
      );

      // A file cannot be expanded, so it must not claim to be collapsed.
      const charlie = row("Charlie.flac");
      expect(charlie.getAttribute("role")).toBe("treeitem");
      expect(charlie.hasAttribute("aria-expanded")).toBe(false);
      expect(charlie.getAttribute("aria-posinset")).toBe(
        String(topLevel.indexOf("Charlie.flac") + 1),
      );

      // The active descendant is the row the keyboard is on, and that row is
      // the tree's single Tab stop.
      await pressKey("Home");
      const first = topLevel[0];
      expect(tree.getAttribute("aria-activedescendant")).toBe(row(first).id);
      expect(row(first).getAttribute("tabindex")).toBe("0");
      // Only the cursor row is in the Tab order.
      expect([
        ...view.container.querySelectorAll(".file-tree [tabindex='0']"),
      ]).toEqual([tree.children[0]?.querySelector("[role='treeitem']")]);
      await pressKey("ArrowDown");
      expect(row(first).getAttribute("tabindex")).toBe("-1");
      expect(row(topLevel[1]).getAttribute("tabindex")).toBe("0");

      // Open a folder so the test has a nested row to inspect.
      await pressKey("ArrowRight");
      await tick();
      expect(row("Albums").getAttribute("aria-expanded")).toBe("true");
      const inner = row("Albums/inner.mp3");
      expect(inner.getAttribute("aria-level")).toBe("2");
      expect(inner.getAttribute("aria-posinset")).toBe("1");
      expect(inner.getAttribute("aria-setsize")).toBe("1");

      // The active descendant follows the cursor into the nested row; the
      // treeitem itself is not a Tab stop. DOM focus stays on the row the
      // user activated, so no top-level row can carry the stop either: the
      // tree element becomes its own, which is why it is focusable.
      await pressKey("ArrowRight");
      expect(cursorPath()).toBe("Albums/inner.mp3");
      expect(tree.getAttribute("aria-activedescendant")).toBe(inner.id);
      expect(inner.getAttribute("tabindex")).toBe("-1");
      expect(row("Albums").getAttribute("tabindex")).toBe("-1");
      expect(
        view.container.querySelector(".file-tree [tabindex='0']"),
      ).toBeNull();
      expect(tree.getAttribute("tabindex")).toBe("0");
    });

    it("does not open a collapsed folder with Right when it is empty", async () => {
      useTree([
        {
          name: "Empty",
          path: "Empty",
          type: "directory",
          has_children: false,
          children: [],
        },
        {
          name: "next.mp3",
          path: "next.mp3",
          type: "file",
          file_type: "audio",
          size: 1,
        },
      ]);
      view = await renderAuthenticated();
      await enterTree();
      await pressKey("Home");
      expect(cursorPath()).toBe("Empty");

      await pressKey("ArrowRight");
      expect(cursorPath()).toBe("Empty");
      expect(callsStartingWith("/api/files/dir?path=Empty")).toHaveLength(0);
    });

    it("moves by a page and to the ends of the tree", async () => {
      // Each folder holds enough rows to fill more than a page, so the jump
      // has to move inside them rather than stopping on a folder row.
      useTree([
        {
          name: "Albums",
          path: "Albums",
          type: "directory",
          children: Array.from({ length: 5 }, (_, index) => ({
            name: `track-${index + 1}.mp3`,
            path: `Albums/track-${index + 1}.mp3`,
            type: "file",
            file_type: "audio",
            size: 1,
          })),
        },
        {
          name: "Zeta",
          path: "Zeta",
          type: "directory",
          children: Array.from({ length: 5 }, (_, index) => ({
            name: `late-${index + 1}.mp3`,
            path: `Zeta/late-${index + 1}.mp3`,
            type: "file",
            file_type: "audio",
            size: 1,
          })),
        },
        {
          name: "loose.flac",
          path: "loose.flac",
          type: "file",
          file_type: "audio",
          size: 1,
        },
      ]);
      view = await renderAuthenticated();
      await enterTree();
      await pressKey("Home");
      expect(cursorPath()).toBe("Albums");

      // Open both folders so the list has enough rows for a page.
      await pressKey("ArrowRight");
      await waitFor(() =>
        expect(visiblePaths()).toContain("Albums/track-1.mp3"),
      );
      await pressKey("End");
      await waitFor(() => expect(cursorPath()).toBe("loose.flac"));
      // End opens nothing: it lands on the last row that is visible.
      expect(visiblePaths().includes("Zeta/late-1.mp3")).toBe(false);

      // A page is twelve rows, so with eight rows open it reaches both ends.
      await pressKey("PageUp");
      expect(cursorPath()).toBe("Albums");
      await pressKey("PageDown");
      expect(cursorPath()).toBe("loose.flac");
      await pressKey("PageDown");
      expect(cursorPath()).toBe("loose.flac");
    });

    it("jumps to the first matching row by typing", async () => {
      useTree(keyboardTree());
      view = await renderAuthenticated();
      await enterTree();
      await pressKey("Home");

      await pressKey("z");
      expect(cursorPath()).toBe("Zulu.flac");
      // Letters within the pause continue the prefix, like a file manager.
      await pressKey("c");
      expect(cursorPath()).toBe("Zulu.flac");
      // After the pause a new search starts from the cursor and wraps.
      await new Promise((resolve) => setTimeout(resolve, 750));
      await pressKey("c");
      expect(cursorPath()).toBe("Charlie.flac");
    });

    it("opens the metadata editor with Ctrl+Enter and moves focus to it", async () => {
      useTree(keyboardTree());
      view = await renderAuthenticated();
      await enterTree();
      await pressKey("Home");

      // A folder is not opened in the editor.
      await pressKey("Enter", { ctrlKey: true });
      expect(callsStartingWith("/api/metadata?")).toHaveLength(0);

      await pressKey("End");
      await waitFor(() => expect(cursorPath()).toBe("Zulu.flac"));
      await pressKey("Enter", { ctrlKey: true });

      await screen.findByRole("heading", { name: "Metadata Editor" });
      await waitFor(() => {
        expect(document.activeElement?.closest(".right-panel")).toBeTruthy();
      });
    });

    it("renames the row the cursor is on, not the selection", async () => {
      useTree(keyboardTree());
      view = await renderAuthenticated();
      await fireEvent.click(row("Charlie.flac"));
      await enterTree();

      await pressKey("End");
      await waitFor(() => expect(cursorPath()).toBe("Zulu.flac"));

      // The row is the event target for the shortcuts, as in a browser.
      await fireEvent.keyDown(
        document.getElementById(treeRowId("Zulu.flac")) ?? window,
        {
          key: "F2",
        },
      );
      expect(get(renamingPath)).toBe("Zulu.flac");

      renamingPath.set(null);
      await fireEvent.keyDown(
        document.getElementById(treeRowId("Zulu.flac")) ?? window,
        {
          key: "Delete",
        },
      );
      await waitFor(() => expect(callsTo("/api/delete")).toHaveLength(1));
      expect(callsTo("/api/delete")[0][1]).toMatchObject({
        body: JSON.stringify({ path: "Zulu.flac" }),
      });
    });

    it("turns the tree keys off when the keyboard leaves the tree", async () => {
      useTree(keyboardTree());
      view = await renderAuthenticated();
      await enterTree();
      await pressKey("Home");

      const search = screen.getByPlaceholderText(/Search files/);
      search.focus();
      await fireEvent.keyDown(search, { key: "ArrowDown" });
      await tick();
      expect(cursorPath()).toBe("2020");
    });

    it("ignores tree keys while renaming or with a modal open", async () => {
      useTree(keyboardTree());
      view = await renderAuthenticated();
      await enterTree();
      await pressKey("Home");

      renamingPath.set("Zulu.flac");
      await pressKey("ArrowDown");
      expect(cursorPath()).toBe("2020");
      renamingPath.set(null);

      await fireEvent.click(screen.getByRole("button", { name: "Help" }));
      await pressKey("ArrowDown");
      expect(cursorPath()).toBe("2020");
    });

    it("puts exactly one row in the tab order", async () => {
      useTree(keyboardTree());
      view = await renderAuthenticated();
      const rows = [
        ...view.container.querySelectorAll(
          ".file-tree-container .file, .file-tree-container .directory",
        ),
      ];
      const tabbable = rows.filter(
        (element) => element.getAttribute("tabindex") === "0",
      );
      expect(tabbable).toHaveLength(1);
    });

    it("uses a separate row id scheme in the search view", async () => {
      useTree(keyboardTree());
      searchReply = {
        results: [
          {
            name: "Zulu.flac",
            path: "Zulu.flac",
            type: "file",
            parents: [],
          },
        ],
        truncated: false,
      };
      view = await renderAuthenticated();
      const search = /** @type {HTMLInputElement} */ (
        screen.getByPlaceholderText(/Search files/)
      );
      await fireEvent.input(search, { target: { value: "zulu" } });
      await fireEvent.keyDown(search, { key: "Enter" });

      await waitFor(() =>
        expect(
          document.getElementById(treeRowId("Zulu.flac", "search-")),
        ).toBeTruthy(),
      );
      expect(document.getElementById(treeRowId("Zulu.flac"))).toBeNull();
    });

    it("returns focus to the renamed row after F2 + Enter", async () => {
      useTree(keyboardTree());
      apiOverrides["/api/rename"] = makeResponse({
        success: true,
        newPath: "Renamed.flac",
      });
      view = await renderAuthenticated();
      await fireEvent.click(row("Charlie.flac"));
      await screen.findByRole("heading", { name: "Metadata Editor" });

      await enterTree();
      await pressKey("End");
      await waitFor(() => expect(cursorPath()).toBe("Zulu.flac"));

      const target = document.getElementById(treeRowId("Zulu.flac")) ?? window;
      fireEvent.keyDown(target, { key: "F2" });
      const input = /** @type {HTMLInputElement} */ (
        view.container.querySelector(".rename-input")
      );
      await waitFor(() => expect(input).toBeTruthy());

      await fireEvent.input(input, { target: { value: "Renamed.flac" } });
      fireEvent.keyDown(input, { key: "Enter" });
      await waitFor(() => expect(callsTo("/api/rename")).toHaveLength(1));

      // Focus goes back to the row under the cursor, not the selected file
      // (Charlie.flac is still selected and shown in the editor). The stub
      // keeps serving the old name, so the row may be the old path.
      await waitFor(() =>
        expect(document.activeElement?.getAttribute("id")).not.toBe(
          treeRowId("Charlie.flac"),
        ),
      );
      expect(document.activeElement).not.toBe(document.body);
      expect(document.activeElement?.getAttribute("id")).toBe(
        treeRowId(cursorPath() ?? ""),
      );
      // The selection keeps showing the audio file in the player and editor.
      expect(cursorPath()).not.toBe("Charlie.flac");
      expect(
        view.container
          .querySelector(".file.selected")
          ?.getAttribute("data-file-path"),
      ).toBe("Charlie.flac");
      expect(
        screen.getByRole("heading", { name: "Metadata Editor" }),
      ).toBeTruthy();
    });

    it("returns focus to the row after cancelling a rename with Escape", async () => {
      useTree(keyboardTree());
      view = await renderAuthenticated();
      await fireEvent.click(row("Charlie.flac"));
      await screen.findByRole("heading", { name: "Metadata Editor" });
      await enterTree();
      await pressKey("End");
      await waitFor(() => expect(cursorPath()).toBe("Zulu.flac"));

      const target = document.getElementById(treeRowId("Zulu.flac")) ?? window;
      fireEvent.keyDown(target, { key: "F2" });
      const input = /** @type {HTMLInputElement} */ (
        view.container.querySelector(".rename-input")
      );
      await waitFor(() => expect(input).toBeTruthy());
      fireEvent.keyDown(input, { key: "Escape" });

      // Cancelling returns to the cursor row, not the selection.
      await waitFor(() =>
        expect(document.activeElement?.getAttribute("id")).toBe(
          treeRowId("Zulu.flac"),
        ),
      );
      expect(callsTo("/api/rename")).toHaveLength(0);
    });

    it("keeps focus in the right panel after a rename started there", async () => {
      useTree(keyboardTree());
      view = await renderAuthenticated();
      await fireEvent.click(row("Charlie.flac"));
      await screen.findByRole("heading", { name: "Metadata Editor" });

      // Focus a real control in the right panel, then end a rename without
      // touching the tree: the keyboard must stay where the user left it.
      const field = /** @type {HTMLInputElement | null} */ (
        view.container.querySelector(".right-panel input")
      );
      expect(field).toBeTruthy();
      field?.focus();
      const before = document.activeElement;

      renamingPath.set("Zulu.flac");
      await waitFor(() =>
        expect(view.container.querySelector(".rename-input")).toBeTruthy(),
      );
      renamingPath.set(null);
      await tick();
      await tick();

      expect(document.activeElement).toBe(before);
    });

    it("hides the dashed cursor after a click and shows it on a key press", async () => {
      useTree(keyboardTree());
      view = await renderAuthenticated();
      await fireEvent.click(row("Charlie.flac"));
      await screen.findByRole("heading", { name: "Metadata Editor" });

      // After a mouse click the selection highlight is the only one shown.
      expect(cursorPath()).toBe(null);
      expect(
        document.querySelectorAll(".file-tree-container .cursor"),
      ).toHaveLength(0);

      // Moving with the keyboard brings the dashed outline back.
      await enterTree();
      await pressKey("ArrowUp");
      await waitFor(() => expect(cursorPath()).not.toBe(null));
      expect(
        document.querySelectorAll(".file-tree-container .cursor"),
      ).toHaveLength(1);
    });

    it("opens a file in the editor with Ctrl+Enter on the row itself", async () => {
      useTree(keyboardTree());
      view = await renderAuthenticated();
      await enterTree();
      await pressKey("End");
      await waitFor(() => expect(cursorPath()).toBe("Zulu.flac"));

      const focused = document.getElementById(treeRowId("Zulu.flac")) ?? window;
      fireEvent.keyDown(focused, {
        key: "Enter",
        ctrlKey: true,
        bubbles: true,
      });

      await screen.findByRole("heading", { name: "Metadata Editor" });
      await waitFor(() =>
        expect(document.activeElement?.closest(".right-panel")).toBeTruthy(),
      );
    });

    it("switches between the tree and the right panel with Ctrl+Shift+E", async () => {
      useTree(keyboardTree());
      view = await renderAuthenticated();
      await fireEvent.click(row("Charlie.flac"));
      await screen.findByRole("heading", { name: "Metadata Editor" });

      // The direction follows where the key is pressed: from the tree it goes
      // to the right panel, from the right panel back to the cursor row.
      const treeRow = document.getElementById(treeRowId("Charlie.flac"));
      fireEvent.keyDown(treeRow ?? window, {
        key: "E",
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
      });
      await waitFor(() =>
        expect(document.activeElement?.closest(".right-panel")).toBeTruthy(),
      );

      fireEvent.keyDown(document.activeElement ?? window, {
        key: "E",
        ctrlKey: true,
        shiftKey: true,
      });
      await waitFor(() =>
        expect(
          document.activeElement?.closest(".file-tree-panel"),
        ).toBeTruthy(),
      );
    });
  });

  describe("playback shortcut", () => {
    it("plays and pauses with Space outside of controls", async () => {
      isAuthenticated.set(true);
      const view = await renderAuthenticated();
      await fireEvent.click(node(view, "loose.flac"));
      await screen.findByRole("heading", { name: "Metadata Editor" });
      const playSpy = vi
        .spyOn(HTMLMediaElement.prototype, "play")
        .mockResolvedValue(undefined);

      fireEvent.keyDown(document.body, { key: " " });
      await waitFor(() => expect(playSpy).toHaveBeenCalled());

      fireEvent.keyDown(document.body, { key: " " });
      await waitFor(() =>
        expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled(),
      );
    });

    it("plays and pauses with Space on a focused button too", async () => {
      // Space is the player key everywhere. Leaving it to the focused button
      // meant that after a dialog closed, focus return put focus back on the
      // opener and Space re-opened the dialog instead of playing.
      isAuthenticated.set(true);
      const view = await renderAuthenticated();
      await fireEvent.click(node(view, "loose.flac"));
      await screen.findByRole("heading", { name: "Metadata Editor" });
      const playSpy = vi
        .spyOn(HTMLMediaElement.prototype, "play")
        .mockResolvedValue(undefined);
      const help = screen.getByRole("button", { name: "Help" });
      help.focus();

      fireEvent.keyDown(help, { key: " " });
      await waitFor(() => expect(playSpy).toHaveBeenCalled());

      fireEvent.keyDown(help, { key: " " });
      await waitFor(() =>
        expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled(),
      );
    });

    it("plays on Space over a focused select", async () => {
      // A <select> used to count as a typing field, so Space opened the
      // dropdown instead of playing. Only controls that Space genuinely
      // operates natively keep it.
      isAuthenticated.set(true);
      const view = await renderAuthenticated();
      await fireEvent.click(node(view, "loose.flac"));
      await screen.findByRole("heading", { name: "Metadata Editor" });
      const playSpy = vi
        .spyOn(HTMLMediaElement.prototype, "play")
        .mockResolvedValue(undefined);
      const select = document.createElement("select");
      select.innerHTML = "<option>a</option>";
      document.body.appendChild(select);
      select.focus();

      fireEvent.keyDown(select, { key: " " });
      await waitFor(() => expect(playSpy).toHaveBeenCalled());
      select.remove();
    });

    it("plays on Space over the volume slider", async () => {
      // The slider kept Space reserved but did nothing with it, so touching the
      // volume made playback control stop working.
      isAuthenticated.set(true);
      const view = await renderAuthenticated();
      await fireEvent.click(node(view, "loose.flac"));
      await screen.findByRole("heading", { name: "Metadata Editor" });
      const playSpy = vi
        .spyOn(HTMLMediaElement.prototype, "play")
        .mockResolvedValue(undefined);
      const slider = view.container.querySelector("input[type='range']");
      expect(slider).toBeTruthy();
      /** @type {HTMLElement} */ (slider).focus();

      fireEvent.keyDown(/** @type {HTMLElement} */ (slider), { key: " " });
      await waitFor(() => expect(playSpy).toHaveBeenCalled());
    });

    it("keeps the player usable and Space playing in the lyrics editor", async () => {
      // The lyrics editor marks the player as a dialog companion, so its
      // controls stay out of the inert page. Space belongs to playback there,
      // not to the focused button (which would e.g. insert a timestamp).
      isAuthenticated.set(true);
      const view = await renderAuthenticated();
      await fireEvent.click(node(view, "loose.flac"));
      await screen.findByRole("heading", { name: "Metadata Editor" });
      const playSpy = vi
        .spyOn(HTMLMediaElement.prototype, "play")
        .mockResolvedValue(undefined);

      await fireEvent.click(
        screen.getByRole("button", { name: "Edit synced lyrics" }),
      );
      const dialog = await screen.findByRole("dialog", {
        name: "Synced lyrics editor",
      });
      const player = /** @type {HTMLElement} */ (
        view.container.querySelector(".player-wrapper")
      );
      expect(player.getAttribute("data-dialog-companion")).toBe("true");
      expect(player.inert).toBeFalsy();

      // A click on a player control does not reach the dialog overlay.
      await fireEvent.click(
        /** @type {HTMLElement} */ (view.container.querySelector(".play-btn")),
      );
      await waitFor(() => expect(playSpy).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.getByTitle("Pause")).toBeTruthy());
      expect(
        screen.getByRole("dialog", { name: "Synced lyrics editor" }),
      ).toBeTruthy();

      // Space inside the dialog is the player key, not an activator for the
      // focused editor button, and the dialog stays open.
      const clear = screen.getByTitle("Clear all timestamps");
      clear.focus();
      await fireEvent.keyDown(clear, { key: " " });
      await waitFor(() =>
        expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled(),
      );
      expect(
        screen.getByRole("dialog", { name: "Synced lyrics editor" }),
      ).toBeTruthy();
      expect(screen.getAllByText("[00:01.00]").length).toBeGreaterThan(0);
      expect(dialog.isConnected).toBe(true);
    });

    it("still types a space into a text field", async () => {
      // Typing surfaces keep their own Space; only the player takes the key
      // elsewhere.
      isAuthenticated.set(true);
      const view = await renderAuthenticated();
      await fireEvent.click(node(view, "loose.flac"));
      await screen.findByRole("heading", { name: "Metadata Editor" });
      const playSpy = vi
        .spyOn(HTMLMediaElement.prototype, "play")
        .mockResolvedValue(undefined);
      const field = /** @type {HTMLInputElement} */ (
        view.container.querySelector(".right-panel input[type='text']")
      );
      expect(field).toBeTruthy();

      fireEvent.keyDown(field, { key: " " });
      await Promise.resolve();

      expect(playSpy).not.toHaveBeenCalled();
    });
  });

  it("refreshes the tree on the refreshFileTree event", async () => {
    isAuthenticated.set(true);
    await renderAuthenticated();

    window.dispatchEvent(new Event("refreshFileTree"));

    await waitFor(() => expect(rootDirectoryCalls()).toHaveLength(2));
  });

  it("uploads dropped files to the hovered folder", async () => {
    isAuthenticated.set(true);
    const view = await renderAuthenticated();
    const file = new File(["audio"], "new.mp3", { type: "audio/mpeg" });

    await fireEvent.drop(node(view, "Albums"), {
      dataTransfer: {
        types: ["Files"],
        items: [],
        files: [file],
        getData: () => "",
      },
    });

    await waitFor(() => expect(startDropMock).toHaveBeenCalledTimes(1));
    expect(startDropMock).toHaveBeenCalledWith(
      expect.objectContaining({
        files: [file],
        targetPath: "Albums",
        existing: expect.any(Map),
        conflict: "skip-identical",
        onComplete: expect.any(Function),
      }),
    );
  });

  it("uploads a picked folder into the selected folder", async () => {
    isAuthenticated.set(true);
    const view = await renderAuthenticated();
    const file = new File(["audio"], "picked.mp3", { type: "audio/mpeg" });

    await fireEvent.click(node(view, "Albums"));
    const input = /** @type {HTMLInputElement} */ (
      view.container.querySelector('input[type="file"]')
    );
    await fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => expect(startDropMock).toHaveBeenCalledTimes(1));
    expect(startDropMock).toHaveBeenCalledWith(
      expect.objectContaining({ files: [file], targetPath: "Albums" }),
    );
  });

  it("logs out and returns to the login screen", async () => {
    isAuthenticated.set(true);
    await renderAuthenticated();

    await fireEvent.click(screen.getByRole("button", { name: "Logout" }));

    expect(await screen.findByRole("heading", { name: "Login" })).toBeTruthy();
    expect(get(isAuthenticated)).toBe(false);
    expect(screen.queryByText("File Browser")).toBeNull();
  });

  it("loads the tree again after logging out and back in", async () => {
    isAuthenticated.set(true);
    await renderAuthenticated();

    await fireEvent.click(screen.getByRole("button", { name: "Logout" }));
    await screen.findByRole("heading", { name: "Login" });

    await act(() => {
      isAuthenticated.set(true);
    });

    await waitFor(() => expect(rootDirectoryCalls()).toHaveLength(2));
  });

  it("shows the upload progress bar", async () => {
    isAuthenticated.set(true);
    const view = await renderAuthenticated();

    upload.set({
      ...get(upload),
      phase: "running",
      totalBytes: 100,
      doneBytes: 25,
    });

    await waitFor(() =>
      expect(view.container.querySelector(".upload-progress-bar")).toBeTruthy(),
    );
    expect(
      /** @type {HTMLElement} */ (
        view.container.querySelector(".upload-progress-bar")
      ).style.width,
    ).toBe("25%");
  });

  it("does not load audio when the player is disabled", async () => {
    isAuthenticated.set(true);
    settings.update((current) => ({ ...current, enablePlayer: false }));
    const view = await renderAuthenticated();

    await fireEvent.click(node(view, "loose.flac"));
    await screen.findByRole("heading", { name: "Metadata Editor" });

    expect(callsStartingWith("/api/audio?")).toHaveLength(0);
  });

  it("logs out when the API answers 401", async () => {
    isAuthenticated.set(true);
    apiOverrides["/api/files/dir"] = makeResponse(
      { error: "expired" },
      { status: 401 },
    );

    render(App);

    expect(await screen.findByRole("heading", { name: "Login" })).toBeTruthy();
    expect(get(isAuthenticated)).toBe(false);
  });

  it("rejects a file tree response that is not JSON", async () => {
    isAuthenticated.set(true);
    apiOverrides["/api/files/dir"] = makeResponse("plain text", {
      contentType: "text/plain",
    });

    render(App);

    expect(await screen.findByText("Failed to load files")).toBeTruthy();
    expect(
      screen.getByText("Expected a JSON response but received text/plain"),
    ).toBeTruthy();
  });

  it("renames the selected file and reloads the tree", async () => {
    isAuthenticated.set(true);
    apiOverrides["/api/rename"] = makeResponse({
      success: true,
      newPath: "renamed.flac",
    });
    const view = await renderAuthenticated();

    await fireEvent.click(node(view, "loose.flac"));
    await screen.findByRole("heading", { name: "Metadata Editor" });
    await fireEvent.keyDown(window, { key: "F2" });

    const input = screen.getByDisplayValue("loose.flac");
    await fireEvent.input(input, { target: { value: "renamed.flac" } });
    await fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(callsTo("/api/rename")).toHaveLength(1));
    expect(callsTo("/api/rename")[0][1]).toMatchObject({
      body: JSON.stringify({ oldPath: "loose.flac", newName: "renamed.flac" }),
    });
    expect(await screen.findByText("Renamed successfully")).toBeTruthy();
    expect(rootDirectoryCalls()).toHaveLength(2);
  });

  it("reports a rename failure", async () => {
    isAuthenticated.set(true);
    apiOverrides["/api/rename"] = makeResponse(
      { error: "name taken" },
      { status: 500 },
    );
    const view = await renderAuthenticated();

    await fireEvent.click(node(view, "loose.flac"));
    await screen.findByRole("heading", { name: "Metadata Editor" });
    await fireEvent.keyDown(window, { key: "F2" });
    const input = screen.getByDisplayValue("loose.flac");
    await fireEvent.input(input, { target: { value: "taken.flac" } });
    await fireEvent.keyDown(input, { key: "Enter" });

    expect(await screen.findByText("Rename failed: name taken")).toBeTruthy();
  });

  it("deletes a folder from the keyboard", async () => {
    isAuthenticated.set(true);
    const view = await renderAuthenticated();

    await fireEvent.click(node(view, "Albums"));
    await screen.findByRole("heading", { name: "Folder Overview" });
    await fireEvent.keyDown(window, { key: "Delete" });

    await waitFor(() => expect(callsTo("/api/delete")).toHaveLength(1));
    expect(callsTo("/api/delete")[0][1]).toMatchObject({
      body: JSON.stringify({ path: "Albums" }),
    });
    expect(await screen.findByText("Deleted successfully")).toBeTruthy();
  });

  it("reports a delete failure", async () => {
    isAuthenticated.set(true);
    apiOverrides["/api/delete"] = makeResponse(
      { error: "locked" },
      { status: 500 },
    );
    const view = await renderAuthenticated();

    await fireEvent.click(node(view, "loose.flac"));
    await screen.findByRole("heading", { name: "Metadata Editor" });
    await fireEvent.keyDown(window, { key: "Delete" });

    expect(await screen.findByText("Delete failed: locked")).toBeTruthy();
  });

  it("reports a move failure after a tree drag", async () => {
    isAuthenticated.set(true);
    apiOverrides["/api/move"] = makeResponse(
      { error: "destination exists" },
      { status: 500 },
    );
    const view = await renderAuthenticated();

    await fireEvent.pointerDown(node(view, "loose.flac"), {
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      clientX: 20,
      clientY: 20,
    });
    await fireEvent.pointerMove(window, {
      pointerId: 1,
      pointerType: "mouse",
      buttons: 1,
      clientX: 30,
      clientY: 30,
    });
    await fireEvent.pointerUp(node(view, "Albums"), {
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      clientX: 60,
      clientY: 60,
    });

    expect(
      await screen.findByText("Move failed: destination exists"),
    ).toBeTruthy();
  });

  it("cancels a pointer drag without moving anything", async () => {
    isAuthenticated.set(true);
    const view = await renderAuthenticated();

    await fireEvent.pointerDown(node(view, "loose.flac"), {
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      clientX: 20,
      clientY: 20,
    });
    await fireEvent.pointerMove(window, {
      pointerId: 1,
      pointerType: "mouse",
      buttons: 1,
      clientX: 30,
      clientY: 30,
    });
    expect(document.querySelector(".tree-drag-ghost")).not.toBeNull();

    await fireEvent.pointerCancel(window, { pointerId: 1 });
    expect(document.querySelector(".tree-drag-ghost")).toBeNull();

    await fireEvent.pointerUp(node(view, "Albums"), {
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      clientX: 60,
      clientY: 60,
    });

    expect(callsTo("/api/move")).toHaveLength(0);
  });

  it("copies a file from the context menu", async () => {
    isAuthenticated.set(true);
    apiOverrides["/api/copy"] = makeResponse({ success: true });
    const view = await renderAuthenticated();

    await fireEvent.contextMenu(node(view, "loose.flac"), {
      clientX: 10,
      clientY: 10,
    });
    await fireEvent.click(screen.getByText("Copy"));

    await waitFor(() => expect(callsTo("/api/copy")).toHaveLength(1));
    expect(callsTo("/api/copy")[0][1]).toMatchObject({
      body: JSON.stringify({ path: "loose.flac" }),
    });
    expect(await screen.findByText("Copied successfully")).toBeTruthy();
  });

  it("reports a copy failure", async () => {
    isAuthenticated.set(true);
    apiOverrides["/api/copy"] = makeResponse(
      { error: "no space" },
      { status: 500 },
    );
    const view = await renderAuthenticated();

    await fireEvent.contextMenu(node(view, "loose.flac"), {
      clientX: 10,
      clientY: 10,
    });
    await fireEvent.click(screen.getByText("Copy"));

    expect(await screen.findByText("Copy failed: no space")).toBeTruthy();
  });

  it("creates a folder inside the selected folder", async () => {
    isAuthenticated.set(true);
    apiOverrides["/api/mkdir"] = makeResponse({ path: "Albums/New Folder" });
    const view = await renderAuthenticated();

    await fireEvent.contextMenu(node(view, "Albums"), {
      clientX: 10,
      clientY: 10,
    });
    await fireEvent.click(screen.getByText("Create folder"));

    await waitFor(() => expect(callsTo("/api/mkdir")).toHaveLength(1));
    expect(callsTo("/api/mkdir")[0][1]).toMatchObject({
      body: JSON.stringify({ path: "Albums/New Folder" }),
    });
    expect(
      await screen.findByText("Folder created: Albums/New Folder"),
    ).toBeTruthy();
  });

  it("shows a folder created inside a folder that was never expanded", async () => {
    // `refreshFolders` only reloads folders the tree already cached, so a new
    // folder under an unexpanded one used to appear only after a reload.
    /** @type {TreeItem[]} */
    const tree = [
      {
        name: "Albums",
        path: "Albums",
        type: "directory",
        children: [
          {
            name: "song.mp3",
            path: "Albums/song.mp3",
            type: "file",
            file_type: "audio",
          },
        ],
      },
    ];
    isAuthenticated.set(true);
    useTree(tree);
    apiOverrides["/api/mkdir"] = () => {
      tree[0].children?.push({
        name: "New Folder",
        path: "Albums/New Folder",
        type: "directory",
        children: [],
      });
      return makeResponse({ path: "Albums/New Folder" });
    };
    const view = await renderAuthenticated();

    await fireEvent.contextMenu(node(view, "Albums"), {
      clientX: 10,
      clientY: 10,
    });
    await fireEvent.click(screen.getByText("Create folder"));
    await screen.findByText(/Folder created/);
    expect(callsTo("/api/mkdir")).toHaveLength(1);

    // The parent is expanded so the new row is on screen straight away.
    await waitFor(() =>
      expect(
        view.container.querySelector('[data-folder-path="Albums/New Folder"]'),
      ).toBeTruthy(),
    );
  });

  it("reports a folder creation failure", async () => {
    isAuthenticated.set(true);
    apiOverrides["/api/mkdir"] = makeResponse(
      { error: "access denied" },
      { status: 500 },
    );
    await renderAuthenticated();

    await fireEvent.click(screen.getByRole("button", { name: "New Folder" }));

    expect(
      await screen.findByText("Create folder failed: access denied"),
    ).toBeTruthy();
  });

  it("reports an audio load failure", async () => {
    isAuthenticated.set(true);
    vi.spyOn(console, "error").mockImplementation(() => {});
    apiOverrides["/api/audio?path=Albums%2Fsong.mp3"] = makeResponse(
      { error: "bad audio" },
      { status: 500 },
    );
    const view = await renderAuthenticated();

    await fireEvent.click(node(view, "Albums"));
    await fireEvent.click(node(view, "Albums/song.mp3"));

    expect(
      await screen.findByText("Failed to load audio file: bad audio"),
    ).toBeTruthy();
  });

  it("rejects an audio response with the wrong content type", async () => {
    isAuthenticated.set(true);
    vi.spyOn(console, "error").mockImplementation(() => {});
    apiOverrides["/api/audio?path=Albums%2Fsong.mp3"] = makeResponse(
      "not audio",
      { contentType: "text/plain" },
    );
    const view = await renderAuthenticated();

    await fireEvent.click(node(view, "Albums"));
    await fireEvent.click(node(view, "Albums/song.mp3"));

    expect(
      await screen.findByText(
        "Failed to load audio file: Expected an audio file but received text/plain",
      ),
    ).toBeTruthy();
  });

  it("loads audio through a scoped stream URL when range streaming is enabled", async () => {
    useFakeAudio();
    settings.update((current) => ({ ...current, rangeStreaming: true }));
    apiOverrides["/api/audio-token"] = makeResponse({ token: "stream-token" });
    isAuthenticated.set(true);
    const view = await renderAuthenticated();

    await fireEvent.click(node(view, "Albums"));
    await fireEvent.click(node(view, "Albums/song.mp3"));

    await waitFor(() =>
      expect(currentStreamAudio().src).toBe(
        "/api/audio/stream?token=stream-token",
      ),
    );
    expect(callsTo("/api/audio-token")).toHaveLength(1);
    expect(callsStartingWith("/api/audio?")).toHaveLength(0);
  });

  it("seeks in place while a freshly selected stream is still loading", async () => {
    useFakeAudio();
    settings.update((current) => ({ ...current, rangeStreaming: true }));
    let tokenCalls = 0;
    apiOverrides["/api/audio-token"] = () => {
      tokenCalls += 1;
      return makeResponse({ token: `token-${tokenCalls}` });
    };
    isAuthenticated.set(true);
    const view = await renderAuthenticated();

    await fireEvent.click(node(view, "Albums"));
    await fireEvent.click(node(view, "Albums/song.mp3"));
    const audio = currentStreamAudio();
    await waitFor(() =>
      expect(audio.src).toBe("/api/audio/stream?token=token-1"),
    );

    // The metadata has arrived, so the bar can be used, but the first chunk is
    // still on its way and playback has not started. Seeking here must move
    // within the source: clearing the open request is what wedges the element.
    audio.duration = 100;
    audio.emit("loadedmetadata");
    audio.networkState = 2; /* NETWORK_LOADING */
    audio.readyState = 1; /* HAVE_METADATA */

    const progress = /** @type {HTMLElement} */ (
      view.container.querySelector(".progress-bar")
    );
    progress.getBoundingClientRect = () =>
      /** @type {DOMRect} */ ({ left: 0, width: 200, top: 0, height: 3 });
    await fireEvent.click(progress, { clientX: 150 });

    expect(audio.currentTime).toBe(75);
    expect(tokenCalls).toBe(1);
    expect(audio.src).toBe("/api/audio/stream?token=token-1");
  });

  it("seeks in place while the stream has data and restarts only when it has none", async () => {
    useFakeAudio();
    settings.update((current) => ({ ...current, rangeStreaming: true }));
    let tokenCalls = 0;
    apiOverrides["/api/audio-token"] = () => {
      tokenCalls += 1;
      return makeResponse({ token: `token-${tokenCalls}` });
    };
    isAuthenticated.set(true);
    const view = await renderAuthenticated();

    await fireEvent.click(node(view, "Albums"));
    await fireEvent.click(node(view, "Albums/song.mp3"));
    const audio = currentStreamAudio();
    await waitFor(() =>
      expect(audio.src).toBe("/api/audio/stream?token=token-1"),
    );

    audio.duration = 100;
    audio.emit("loadedmetadata");
    await fireEvent.click(screen.getByTitle("Play"));
    audio.emit("playing");

    const progress = /** @type {HTMLElement} */ (
      view.container.querySelector(".progress-bar")
    );
    progress.getBoundingClientRect = () =>
      /** @type {DOMRect} */ ({ left: 0, width: 200, top: 0, height: 3 });

    // The request is still open, but data has buffered. Moving within it costs
    // no request: restarting here drops the open request, which is what leaves
    // the element refusing every later source on a slow link.
    audio.networkState = 2; /* NETWORK_LOADING */
    audio.readyState = 3; /* HAVE_FUTURE_DATA */
    await fireEvent.click(progress, { clientX: 150 });
    expect(audio.currentTime).toBe(75);
    expect(tokenCalls).toBe(1);
    expect(audio.src).toBe("/api/audio/stream?token=token-1");

    // Without the data that jump would only queue a fetch, so the source is
    // restarted instead.
    audio.readyState = 0; /* HAVE_NOTHING */
    await fireEvent.click(progress, { clientX: 50 });
    await waitFor(() => expect(tokenCalls).toBe(2));
    await waitFor(() =>
      expect(audio.src).toBe("/api/audio/stream?token=token-2"),
    );
  });

  it("answers every restart a stalled player asks for", async () => {
    useFakeAudio();
    settings.update((current) => ({ ...current, rangeStreaming: true }));
    let tokenCalls = 0;
    apiOverrides["/api/audio-token"] = () => {
      tokenCalls += 1;
      return makeResponse({ token: `token-${tokenCalls}` });
    };
    isAuthenticated.set(true);
    const view = await renderAuthenticated();

    await fireEvent.click(node(view, "Albums"));
    await fireEvent.click(node(view, "Albums/song.mp3"));
    const audio = currentStreamAudio();
    await waitFor(() =>
      expect(audio.src).toBe("/api/audio/stream?token=token-1"),
    );
    audio.duration = 100;
    audio.emit("loadedmetadata");
    audio.networkState = 2; /* NETWORK_LOADING */

    const progress = /** @type {HTMLElement} */ (
      view.container.querySelector(".progress-bar")
    );
    progress.getBoundingClientRect = () =>
      /** @type {DOMRect} */ ({ left: 0, width: 200, top: 0, height: 3 });
    await fireEvent.click(progress, { clientX: 150 });

    // The app answers the restart with another source...
    await waitFor(() => expect(tokenCalls).toBe(2));

    // ...which this element never starts loading. Selecting the same file
    // again is what recovers that in the browser, and the file browser offers
    // no way to do it, so the user's next seek must produce a real request
    // again: answering only the first one left a player that ignored them.
    audio.attributes = {};
    audio.networkState = 2;
    audio.duration = 100;
    audio.emit("loadedmetadata");
    await fireEvent.click(progress, { clientX: 100 });
    await waitFor(() => expect(tokenCalls).toBe(3));
    expect(audio.src).toBe("/api/audio/stream?token=token-3");
  });

  it("reloads the current track when range streaming is toggled off", async () => {
    useFakeAudio();
    settings.update((current) => ({ ...current, rangeStreaming: true }));
    let tokenCalls = 0;
    apiOverrides["/api/audio-token"] = () => {
      tokenCalls += 1;
      return makeResponse({ token: `token-${tokenCalls}` });
    };
    isAuthenticated.set(true);
    const view = await renderAuthenticated();

    await fireEvent.click(node(view, "Albums"));
    await fireEvent.click(node(view, "Albums/song.mp3"));
    await waitFor(() =>
      expect(currentStreamAudio().src).toBe("/api/audio/stream?token=token-1"),
    );

    settings.update((current) => ({ ...current, rangeStreaming: false }));

    await waitFor(() =>
      expect(
        callsStartingWith("/api/audio?path=Albums%2Fsong.mp3"),
      ).toHaveLength(1),
    );
    await waitFor(() => expect(currentStreamAudio().src).toMatch(/^blob:/));
  });

  it("pauses a range stream before a tag write and resumes at the same position", async () => {
    useFakeAudio();
    settings.update((current) => ({ ...current, rangeStreaming: true }));
    let tokenCalls = 0;
    apiOverrides["/api/audio-token"] = () => {
      tokenCalls += 1;
      return makeResponse({ token: `token-${tokenCalls}` });
    };
    const writeGate = {
      /** @type {((response: unknown) => void) | null} */
      release: null,
    };
    apiOverrides["/api/metadata/file"] = () =>
      new Promise((resolve) => {
        writeGate.release = resolve;
      });
    isAuthenticated.set(true);
    const view = await renderAuthenticated();

    await fireEvent.click(node(view, "Albums"));
    await fireEvent.click(node(view, "Albums/song.mp3"));
    const audio = currentStreamAudio();
    await waitFor(() =>
      expect(audio.src).toBe("/api/audio/stream?token=token-1"),
    );

    // Pretend the track is playing at 37.5 s.
    audio.duration = 100;
    audio.emit("loadedmetadata");
    audio.currentTime = 37.5;
    audio.emit("timeupdate");
    await fireEvent.click(screen.getByTitle("Play"));
    await waitFor(() => expect(screen.getByTitle("Pause")).toBeTruthy());

    const writePromise = fetch("/api/metadata/file", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: "Albums/song.mp3",
        field: "title",
        value: "New title",
      }),
    });

    // The player is unloaded before the request is sent so the write cannot
    // race a range request, then reloaded once the save has finished.
    expect(audio.pause).toHaveBeenCalled();
    expect(audio.src).toBe("");

    writeGate.release?.(makeResponse({ success: true }));
    await writePromise;

    await waitFor(() => expect(tokenCalls).toBe(2), { timeout: 1500 });
    await waitFor(() =>
      expect(audio.src).toBe("/api/audio/stream?token=token-2"),
    );

    audio.duration = 100;
    audio.emit("loadedmetadata");
    await tick();

    expect(audio.currentTime).toBe(37.5);
    expect(audio.play).toHaveBeenCalledTimes(2);
  });

  it("aborts a queued token request when another track is selected", async () => {
    useFakeAudio();
    settings.update((current) => ({ ...current, rangeStreaming: true }));
    const tokenGate = {
      /** @type {AbortSignal | null} */
      signal: null,
      aborted: false,
    };
    apiOverrides["/api/audio-token"] = (/** @type {RequestInit} */ options) =>
      new Promise((_resolve, reject) => {
        const signal = options?.signal;
        if (!signal) return;
        tokenGate.signal = signal;
        signal.addEventListener("abort", () => {
          tokenGate.aborted = true;
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    isAuthenticated.set(true);
    const view = await renderAuthenticated();

    await fireEvent.click(node(view, "Albums"));
    await fireEvent.click(node(view, "Albums/song.mp3"));
    await waitFor(() => expect(tokenGate.signal).not.toBeNull());

    // The link is congested and the token request is still queued when a
    // second file is clicked.
    await fireEvent.click(node(view, "loose.flac"));

    expect(tokenGate.aborted).toBe(true);
    // The abandoned load must not surface as an error toast.
    expect(screen.queryByText(/Failed to load audio file/)).toBeNull();
  });

  it("recovers a failed stream once by re-minting the token", async () => {
    useFakeAudio();
    settings.update((current) => ({ ...current, rangeStreaming: true }));
    let tokenCalls = 0;
    apiOverrides["/api/audio-token"] = () => {
      tokenCalls += 1;
      return makeResponse({ token: `token-${tokenCalls}` });
    };
    isAuthenticated.set(true);
    const view = await renderAuthenticated();

    await fireEvent.click(node(view, "Albums"));
    await fireEvent.click(node(view, "Albums/song.mp3"));
    const audio = currentStreamAudio();
    await waitFor(() =>
      expect(audio.src).toBe("/api/audio/stream?token=token-1"),
    );

    // Pretend the track is playing at 21.5 s when the stream dies.
    audio.duration = 100;
    audio.emit("loadedmetadata");
    audio.currentTime = 21.5;
    audio.emit("timeupdate");
    await fireEvent.click(screen.getByTitle("Play"));
    await waitFor(() => expect(screen.getByTitle("Pause")).toBeTruthy());

    audio.error = { code: 2 };
    audio.emit("error");

    await waitFor(() => expect(tokenCalls).toBe(2));
    await waitFor(() =>
      expect(audio.src).toBe("/api/audio/stream?token=token-2"),
    );

    audio.duration = 100;
    audio.emit("loadedmetadata");
    await tick();

    expect(audio.currentTime).toBe(21.5);
    expect(audio.play).toHaveBeenCalledTimes(2);

    // The reloaded source carries recoveryAttempt=1, so a second failure must
    // not start another token loop.
    audio.error = { code: 2 };
    audio.emit("error");
    await tick();

    expect(tokenCalls).toBe(2);
    expect(audio.src).toBe("/api/audio/stream?token=token-2");
  });

  it("reports a failed upload started by a drop", async () => {
    isAuthenticated.set(true);
    vi.spyOn(console, "error").mockImplementation(() => {});
    startDropMock.mockRejectedValueOnce(new Error("disk full"));
    const view = await renderAuthenticated();
    const file = new File(["audio"], "new.mp3", { type: "audio/mpeg" });

    await fireEvent.drop(node(view, "Albums"), {
      dataTransfer: {
        types: ["Files"],
        items: [],
        files: [file],
        getData: () => "",
      },
    });

    expect(await screen.findByText("Upload failed: disk full")).toBeTruthy();
  });

  it("reports a failed upload from the folder picker", async () => {
    isAuthenticated.set(true);
    vi.spyOn(console, "error").mockImplementation(() => {});
    startDropMock.mockRejectedValueOnce(new Error("offline"));
    const view = await renderAuthenticated();
    await fireEvent.click(node(view, "Albums"));
    const input = /** @type {HTMLInputElement} */ (
      view.container.querySelector('input[type="file"]')
    );
    const file = new File(["audio"], "picked.mp3", { type: "audio/mpeg" });

    await fireEvent.change(input, { target: { files: [file] } });

    expect(await screen.findByText("Upload failed: offline")).toBeTruthy();
  });

  it("ignores an empty folder picker selection", async () => {
    isAuthenticated.set(true);
    const view = await renderAuthenticated();
    const input = /** @type {HTMLInputElement} */ (
      view.container.querySelector('input[type="file"]')
    );

    await fireEvent.change(input, { target: { files: [] } });

    expect(startDropMock).not.toHaveBeenCalled();
  });

  it("does not re-open a dialog when Space is pressed after closing it", async () => {
    // Closing returns focus to the opener (T-19), so Space used to activate
    // that button again. Space is the player key now, not an activator.
    isAuthenticated.set(true);
    const view = await renderAuthenticated();
    await fireEvent.click(node(view, "loose.flac"));
    await screen.findByRole("heading", { name: "Metadata Editor" });
    const playSpy = vi
      .spyOn(HTMLMediaElement.prototype, "play")
      .mockResolvedValue(undefined);

    const help = screen.getByRole("button", { name: "Help" });
    // A real click focuses the button first; `fireEvent.click` does not.
    help.focus();
    await fireEvent.click(help);
    const dialog = await screen.findByRole("dialog", {
      name: "Help and information",
    });
    await fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Help and information" }),
      ).toBeNull(),
    );
    // Focus came back to the button...
    expect(document.activeElement).toBe(help);

    // ...but Space plays/pauses instead of activating it.
    await fireEvent.keyDown(help, { key: " " });
    await waitFor(() => expect(playSpy).toHaveBeenCalled());
    expect(
      screen.queryByRole("dialog", { name: "Help and information" }),
    ).toBeNull();
  });

  it("opens the settings, help and log modals", async () => {
    isAuthenticated.set(true);
    await renderAuthenticated();

    await fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(
      await screen.findByRole("heading", { name: "Settings" }),
    ).toBeTruthy();

    await fireEvent.click(screen.getByRole("button", { name: "Help" }));
    expect(
      await screen.findByRole("heading", { name: "Help & Information" }),
    ).toBeTruthy();

    window.dispatchEvent(new Event("openLogs"));
    expect(
      await screen.findByRole("heading", { name: "Application Logs" }),
    ).toBeTruthy();
  });

  it("toggles the theme from the header", async () => {
    isAuthenticated.set(true);
    await renderAuthenticated();

    expect(get(theme)).toBe("light");
    await fireEvent.click(screen.getByRole("button", { name: "Light" }));

    await waitFor(() => expect(get(theme)).toBe("dark"));
    expect(screen.getByRole("button", { name: "Dark" })).toBeTruthy();
    expect(document.body.classList.contains("dark")).toBe(true);
  });

  it("resizes the panels with the split handle", async () => {
    isAuthenticated.set(true);
    const view = await renderAuthenticated();
    const container = /** @type {HTMLElement} */ (
      view.container.querySelector(".split-container")
    );
    Object.defineProperty(container, "getBoundingClientRect", {
      configurable: true,
      value: () => ({
        left: 0,
        top: 0,
        right: 1000,
        bottom: 600,
        width: 1000,
        height: 600,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }),
    });
    const resizer = /** @type {HTMLElement} */ (
      view.container.querySelector(".resizer")
    );
    const leftPanel = /** @type {HTMLElement} */ (
      view.container.querySelector(".left-panel")
    );

    await fireEvent.mouseDown(resizer);
    expect(document.body.classList.contains("resizing")).toBe(true);

    await fireEvent.mouseMove(document, { clientX: 300 });
    expect(parseFloat(leftPanel.style.width)).toBeCloseTo(30);

    await fireEvent.mouseMove(document, { clientX: 990 });
    expect(parseFloat(leftPanel.style.width)).toBeCloseTo(80);

    await fireEvent.mouseUp(document);
    expect(document.body.classList.contains("resizing")).toBe(false);
  });

  it("warns before unloading the page while uploading", async () => {
    isAuthenticated.set(true);
    const view = await renderAuthenticated();
    upload.set({
      ...get(upload),
      phase: "running",
      totalBytes: 100,
      doneBytes: 20,
    });
    await waitFor(() =>
      expect(view.container.querySelector(".upload-progress-bar")).toBeTruthy(),
    );

    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
  });

  it("does not block unloading when no upload is running", async () => {
    isAuthenticated.set(true);
    await renderAuthenticated();

    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
  });

  it("ends an external drag on blur and Escape", async () => {
    isAuthenticated.set(true);
    const view = await renderAuthenticated();
    const container = /** @type {HTMLElement} */ (
      view.container.querySelector(".container")
    );

    await fireEvent.dragEnter(container, {
      dataTransfer: { types: ["Files"] },
    });
    await waitFor(() =>
      expect(container.classList.contains("dragging")).toBe(true),
    );

    window.dispatchEvent(new Event("blur"));

    await waitFor(() =>
      expect(container.classList.contains("dragging")).toBe(false),
    );

    await fireEvent.dragEnter(container, {
      dataTransfer: { types: ["Files"] },
    });
    await waitFor(() =>
      expect(container.classList.contains("dragging")).toBe(true),
    );

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));

    await waitFor(() =>
      expect(container.classList.contains("dragging")).toBe(false),
    );
  });

  it("keeps the drop overlay while the pointer is inside the window", async () => {
    isAuthenticated.set(true);
    const view = await renderAuthenticated();
    const container = /** @type {HTMLElement} */ (
      view.container.querySelector(".container")
    );

    await fireEvent.dragEnter(container, {
      dataTransfer: { types: ["Files"] },
    });
    await waitFor(() =>
      expect(container.classList.contains("dragging")).toBe(true),
    );

    const leave = (/** @type {number} */ x, /** @type {number} */ y) => {
      const event = new Event("dragleave", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clientX", { value: x });
      Object.defineProperty(event, "clientY", { value: y });
      container.dispatchEvent(event);
    };

    leave(100, 100);
    expect(container.classList.contains("dragging")).toBe(true);

    leave(window.innerWidth + 10, window.innerHeight + 10);
    await waitFor(() =>
      expect(container.classList.contains("dragging")).toBe(false),
    );
  });

  it("accepts a legacy DOMStringList in the drag types", async () => {
    isAuthenticated.set(true);
    const view = await renderAuthenticated();
    const container = /** @type {HTMLElement} */ (
      view.container.querySelector(".container")
    );
    const event = new Event("dragenter", {
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(event, "dataTransfer", {
      value: {
        types: { contains: (/** @type {string} */ type) => type === "Files" },
      },
    });

    container.dispatchEvent(event);

    await waitFor(() =>
      expect(container.classList.contains("dragging")).toBe(true),
    );
  });

  it("ignores a drag that started from a text field", async () => {
    isAuthenticated.set(true);
    const view = await renderAuthenticated();
    const container = /** @type {HTMLElement} */ (
      view.container.querySelector(".container")
    );
    const search = screen.getByPlaceholderText(/Search files/);

    await fireEvent.dragStart(search);
    await fireEvent.dragEnter(container, {
      dataTransfer: { types: ["Files"] },
    });

    expect(container.classList.contains("dragging")).toBe(false);

    await fireEvent.dragEnd(search);
  });

  it("uses the parent folder when files are dropped on a file row", async () => {
    isAuthenticated.set(true);
    const view = await renderAuthenticated();
    const file = new File(["audio"], "new.mp3", { type: "audio/mpeg" });

    await fireEvent.drop(node(view, "loose.flac"), {
      dataTransfer: {
        types: ["Files"],
        items: [],
        files: [file],
        getData: () => "",
      },
    });

    await waitFor(() => expect(startDropMock).toHaveBeenCalledTimes(1));
    expect(startDropMock).toHaveBeenCalledWith(
      expect.objectContaining({ targetPath: "" }),
    );
  });

  it("ignores a drop without files", async () => {
    isAuthenticated.set(true);
    const view = await renderAuthenticated();
    const container = /** @type {HTMLElement} */ (
      view.container.querySelector(".container")
    );

    await fireEvent.drop(container, {
      dataTransfer: { types: ["Files"], items: [], files: [] },
    });

    expect(startDropMock).not.toHaveBeenCalled();
  });

  it("includes nested audio in the recursive folder overview", async () => {
    isAuthenticated.set(true);
    settings.update((current) => ({ ...current, recursiveOverview: true }));
    useTree([
      {
        name: "Albums",
        path: "Albums",
        type: "directory",
        children: [
          {
            name: "song.mp3",
            path: "Albums/song.mp3",
            type: "file",
            file_type: "audio",
            size: 20,
          },
          {
            name: "CD2",
            path: "Albums/CD2",
            type: "directory",
            children: [
              {
                name: "deep.flac",
                path: "Albums/CD2/deep.flac",
                type: "file",
                file_type: "audio",
                size: 20,
              },
            ],
          },
        ],
      },
    ]);
    const view = await renderAuthenticated();

    await fireEvent.click(node(view, "Albums"));
    await fireEvent.click(screen.getByTitle("Toggle folder metadata overview"));

    // The nested folder is not expanded, so the recursive overview loads it on
    // demand. Both audio files must then be checked exactly once each.
    await waitFor(() =>
      expect(callsStartingWith("/api/metadata?path=")).toContainEqual(
        expect.arrayContaining([
          expect.stringContaining("Albums%2FCD2%2Fdeep.flac"),
        ]),
      ),
    );
    /** @param {string} path */
    const metadataCallsFor = (path) =>
      callsStartingWith(`/api/metadata?path=${encodeURIComponent(path)}`);
    expect(metadataCallsFor("Albums/song.mp3").length).toBe(1);
    expect(metadataCallsFor("Albums/CD2/deep.flac").length).toBe(1);
  });

  it("keeps the recursive overview accurate for a nested selected folder", async () => {
    isAuthenticated.set(true);
    settings.update((current) => ({ ...current, recursiveOverview: true }));
    useTree([
      {
        name: "Albums",
        path: "Albums",
        type: "directory",
        children: [
          {
            name: "song.mp3",
            path: "Albums/song.mp3",
            type: "file",
            file_type: "audio",
            size: 20,
          },
          {
            name: "CD2",
            path: "Albums/CD2",
            type: "directory",
            children: [
              {
                name: "deep.flac",
                path: "Albums/CD2/deep.flac",
                type: "file",
                file_type: "audio",
                size: 20,
              },
            ],
          },
        ],
      },
    ]);
    // Simulate a file that is missing a field so the overview has something to
    // report instead of the "all fields present" empty state.
    apiOverrides[
      "/api/metadata?path=Albums%2FCD2%2Fdeep.flac&includePicture=false"
    ] = makeResponse({ ...metadata, title: "" });
    const view = await renderAuthenticated();

    // Open Albums so the nested folder is rendered, then switch the overview to
    // it. The lazy tree only keeps root entries in `treeData`, so the recursive
    // walk has to start from the selected path itself.
    await fireEvent.click(node(view, "Albums"));
    await fireEvent.click(screen.getByTitle("Toggle folder metadata overview"));
    await waitFor(() =>
      expect(
        view.container.querySelector('[data-folder-path="Albums/CD2"]'),
      ).toBeTruthy(),
    );
    await fireEvent.click(node(view, "Albums/CD2"));

    expect(
      await screen.findByText(/1 of 1 files have missing fields/),
    ).toBeTruthy();
    expect(
      screen.queryByText("All files have selected metadata fields"),
    ).toBeNull();
  });

  it("only checks direct children without recursive overview", async () => {
    isAuthenticated.set(true);
    useTree([
      {
        name: "Albums",
        path: "Albums",
        type: "directory",
        children: [
          {
            name: "song.mp3",
            path: "Albums/song.mp3",
            type: "file",
            file_type: "audio",
            size: 20,
          },
          {
            name: "CD2",
            path: "Albums/CD2",
            type: "directory",
            children: [
              {
                name: "deep.flac",
                path: "Albums/CD2/deep.flac",
                type: "file",
                file_type: "audio",
                size: 20,
              },
            ],
          },
        ],
      },
    ]);
    const view = await renderAuthenticated();

    await fireEvent.click(node(view, "Albums"));
    await fireEvent.click(screen.getByTitle("Toggle folder metadata overview"));

    await waitFor(() =>
      expect(callsStartingWith("/api/metadata?path=")).toHaveLength(1),
    );
    expect(
      callsStartingWith("/api/metadata?path=Albums%2FCD2%2Fdeep.flac"),
    ).toHaveLength(0);
  });

  it("fills the direct folder overview after a lazy folder arrives", async () => {
    isAuthenticated.set(true);
    /** @type {(value: unknown) => void} */
    let resolveAlbums = () => {};
    const albumsReply = new Promise((resolve) => {
      resolveAlbums = resolve;
    });
    apiOverrides["/api/files/dir?path=Albums"] = albumsReply;
    const view = await renderAuthenticated();

    // Select and expand Albums while its listing is still in flight.
    await fireEvent.click(node(view, "Albums"));
    await fireEvent.click(screen.getByTitle("Toggle folder metadata overview"));

    // The folder arrives after the overview already rendered its empty state.
    // The direct list must update and fetch the audio metadata.
    resolveAlbums(makeDirectoryReply("Albums"));

    await waitFor(() =>
      expect(
        callsStartingWith("/api/metadata?path=Albums%2Fsong.mp3"),
      ).toHaveLength(1),
    );
  });

  it("loads a selected folder for the overview after its cache is dropped", async () => {
    isAuthenticated.set(true);
    // The overview reads the lazy cache, and only an expanded row loads a
    // folder. Renaming (or moving) a collapsed folder drops its cache entry
    // and leaves no row to reload it, so the overview used to report the
    // folder as empty until it was expanded again.
    /** @type {TreeItem[]} */
    const tree = [
      {
        name: "A",
        path: "A",
        type: "directory",
        children: [
          {
            name: "a.mp3",
            path: "A/a.mp3",
            type: "file",
            file_type: "audio",
            size: 10,
          },
        ],
      },
      {
        name: "Zulu.flac",
        path: "Zulu.flac",
        type: "file",
        file_type: "audio",
        size: 40,
      },
    ];
    useTree(tree);
    apiOverrides["/api/rename"] = (/** @type {{ body: string }} */ options) => {
      const { oldPath, newName } = JSON.parse(options.body);
      const item = tree.find((entry) => entry.path === oldPath);
      if (item) {
        // Replace the children instead of mutating them, so the cache entry
        // for the old path is not repathed in place.
        item.children = item.children?.map((child) => ({
          ...child,
          path: `${newName}/${child.name}`,
        }));
        item.name = newName;
        item.path = newName;
      }
      return makeResponse({ success: true, newPath: newName });
    };
    // The overview lists a file only when it has a missing field; give the
    // renamed copy one so the assertion is about the file list, not a count.
    apiOverrides[
      `/api/metadata?path=${encodeURIComponent("B/a.mp3")}&includePicture=false`
    ] = makeResponse({ ...metadata, title: "" });

    const view = await renderAuthenticated();

    // Select and expand A, then collapse it: the cache entry stays but no row
    // is left to reload the folder when its path changes.
    await fireEvent.click(node(view, "A"));
    expect(await screen.findByText("a.mp3")).toBeTruthy();
    await fireEvent.click(node(view, "A"));
    await waitFor(() => expect(screen.queryByText("a.mp3")).toBeNull());

    await fireEvent.keyDown(window, { key: "F2" });
    const input = screen.getByDisplayValue("A");
    await fireEvent.input(input, { target: { value: "B" } });
    await fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(callsTo("/api/rename")).toHaveLength(1));
    expect(await screen.findByText("Renamed successfully")).toBeTruthy();

    await fireEvent.click(screen.getByTitle("Toggle folder metadata overview"));

    // The renamed folder must be fetched and its file checked, rather than the
    // overview reporting an empty folder.
    expect(
      await screen.findByText("1 of 1 files have missing fields"),
    ).toBeTruthy();
    expect(screen.getByText("a.mp3")).toBeTruthy();
    expect(
      screen.queryByText("All files have selected metadata fields"),
    ).toBeNull();
  });
});

<!-- src/App.svelte -->
<script>
  import { onMount, tick } from "svelte";
  import { get } from "svelte/store";
  import { SvelteSet } from "svelte/reactivity";

  import ToastContainer from "./components/ToastContainer.svelte";
  import TreeNode from "./components/TreeNode.svelte";
  import MetadataEditor from "./components/MetadataEditor.svelte";
  import Player from "./components/Player.svelte";
  import SortButton from "./components/SortButton.svelte";
  import ImageViewer from "./components/ImageViewer.svelte";
  import Login from "./components/Login.svelte";
  import HelpModal from "./components/HelpModal.svelte";
  import LogViewer from "./components/LogViewer.svelte";
  import SettingsModal from "./components/SettingsModal.svelte";
  import TextEditor from "./components/TextEditor.svelte";
  import FolderOverview from "./components/FolderOverview.svelte";
  import UploadTray from "./components/UploadTray.svelte";

  import {
    sortItems,
    sortConfig,
    theme,
    toast,
    toggleTheme,
    renamingPath,
    isAuthenticated,
    initAuth,
    logout,
    getAuthHeaders,
    fetchVersionInfo,
    settings,
    applyThemeFromSettings,
    isAudioFile,
    readApiError,
    upload,
    startDrop,
    buildExistingIndex,
    loadUploadLimit,
    tree,
    loadTree,
    loadDirectory,
    refreshDirectories,
    invalidateDirectory,
    resetTree,
    parentPath,
    childPath,
    getChildren,
    searchResults,
    searchLibrary,
    childrenByPath,
    flattenVisibleRows,
    rowIndexOf,
    stepRow,
    firstRow,
    lastRow,
    pageRow,
    firstChildRow,
    parentRow,
    findByPrefix,
    treeRowId,
    shouldIgnoreShortcut,
    isTypeAheadKey,
    isTypingTarget,
    isOverlayOpen,
    topDialogTakesPlayerSpace,
    treeFocusMode,
    contextMenu,
  } from "./utils/index.js";

  // Wait for the user to stop typing before asking the server, and ignore
  // queries that are too short to be useful.
  const SEARCH_DEBOUNCE_MS = 400;
  const MIN_SEARCH_LENGTH = 3;

  import "./app.css";

  // Apply theme before any DOM updates
  $effect.pre(() => {
    applyThemeFromSettings($settings);
  });

  /**
   * @typedef {Object} TreeItem
   * @property {string} name
   * @property {string} path
   * @property {string} type
   * @property {string} [file_type]
   * @property {number} [size]
   * @property {TreeItem[]} [children]
   * @property {boolean} [has_children]
   * @property {number} [folder_count]
   * @property {number} [file_count]
   * @property {number} [file_size]
   */

  /**
   * @typedef {Object} AudioFile
   * @property {string} url
   * @property {string} name
   * @property {string} originalName
   * @property {string} [type]
   * @property {"blob" | "stream"} [mode]
   * @property {number} [startTime]
   * @property {boolean} [autoplay]
   * @property {number} [recoveryAttempt]
   */

  /**
   * The instance API Player exposes via `export`.
   * @typedef {Object} PlayerApi
   * @property {(time: number) => boolean} seekToTime
   * @property {() => void} stop
   * @property {() => number} getCurrentTime
   * @property {() => { time: number, playing: boolean }} capturePlaybackState
   * @property {() => Promise<void>} togglePlay
   * @property {() => boolean} isLoadingRange
   * @property {() => boolean} isRestartPending
   * @property {() => HTMLAudioElement | null} getMediaElement
   * @property {(fn: (detail: { path: string, time: number, playing: boolean }) => void) => () => void} onStreamSeekRequest
   */

  /**
   * @typedef {Object} FolderAudioFile
   * @property {string} path
   * @property {string} name
   * @property {string} relativePath
   */

  // ========== STATE VARIABLES ==========
  let isLoading = $state(false);
  // The tree lives in the tree store, which loads folders lazily. `treeData`
  // is the library root from that store; subtrees come from the path cache, so
  // selection, search and the upload index still see what is loaded.
  let treeData = $derived($tree.root);
  let error = $state("");
  // The authenticated effect loads the tree once. Without this guard an empty
  // library re-runs the effect on every reset, looping /api/files/dir.
  let treeRequested = false;

  // Panel states
  let selectedFolder = $state(/** @type {string | null} */ (null));
  let selectedFile = $state(/** @type {string | null} */ (null));

  // Tree expansion state
  let expandedDirs = new SvelteSet();

  // UI states
  let leftPanelWidth = $state(50); // percentage
  let isResizing = $state(false);

  // Player-related state variables
  let audioFile = $state(/** @type {AudioFile | null} */ (null));
  // Whether a stream that never loaded is being retried. Firefox reports a
  // stalled media request with `stalled` even though the server is fine, so a
  // retry is only repeated once and never while one is already in flight.
  let streamReloadPending = $state(false);

  // svelte-ignore non_reactive_update
  /** @type {PlayerApi | undefined} */
  let playerComponent; // Player component reference (not reactive)

  // ========== DRAG AND DROP STATE ==========
  let isDragging = $state(false);
  // A tree item is being moved. Internal moves use pointer events instead of
  // the native HTML5 drag session: Firefox does not dispatch wheel events to
  // the page during a native drag, so the tree could not be scrolled with the
  // wheel while an item was held. A pointer-driven drag keeps normal input.
  let isInternalDrag = $state(false);
  let dragOverElement = $state(/** @type {HTMLElement | null} */ (null)); // Track which element is being hovered
  /** @type {ReturnType<typeof setTimeout> | null} */
  let hoverTimer = null;
  let folderInput = $state(/** @type {HTMLInputElement | null} */ (null));
  /** @type {{ path: string, type: "file" | "directory", name: string, startX: number, startY: number, pointerId: number } | null} */
  let pendingTreeDrag = null;
  /** @type {{ path: string, type: "file" | "directory", name: string } | null} */
  let draggedTreeItem = null;
  /** @type {HTMLElement | null} */
  let treeDragGhost = null;
  /** @type {HTMLElement | null} */
  let appContainer = $state(null);
  // Last pointer position during a tree drag, used by the edge auto-scroll
  // loop (the pointer can be still while the rows move under it).
  let dragPointerX = 0;
  let dragPointerY = 0;
  /** @type {number | null} */
  let dragAutoScrollFrame = null;
  // A drag ends with a click event from the browser; it must not select or
  // expand whatever happens to be under the pointer.
  let suppressTreeClick = false;

  // Upload state lives in the upload store. The flag is only used to warn
  // before closing the tab, since there is no resume yet.
  let isUploading = $derived(
    $upload.phase === "preparing" ||
      $upload.phase === "running" ||
      $upload.phase === "cancelling" ||
      $upload.phase === "blocked",
  );

  let uploadPercent = $derived(
    $upload.totalBytes > 0
      ? Math.min(100, ($upload.doneBytes / $upload.totalBytes) * 100)
      : 0,
  );

  let showProgressBar = $derived(
    $upload.phase === "preparing" ||
      $upload.phase === "running" ||
      $upload.phase === "cancelling" ||
      $upload.phase === "refreshing",
  );

  // Ref for the file tree container
  let fileTreeContainer = $state(/** @type {HTMLDivElement | null} */ (null));

  // Right panel, for moving keyboard focus into the editor.
  let rightPanel = $state(/** @type {HTMLDivElement | null} */ (null));

  // ========== SEARCH STATE ==========
  let searchQuery = $state("");
  // The query the current results were requested for. Searching happens on
  // Enter or after a pause in typing, not on every keystroke.
  let submittedQuery = $state("");
  // Folders opened only so the current matches are visible. They are kept
  // apart from `expandedDirs` so clearing the search restores the tree the
  // user actually had open.
  let searchExpanded = new SvelteSet();

  /** Replace the search-only expansion. */
  /**
   * @param {Iterable<string>} paths
   */
  function setSearchExpanded(paths) {
    searchExpanded.clear();
    for (const path of paths) searchExpanded.add(path);
  }

  // Wait for a pause in typing before searching, so an 8-character query does
  // not fire 8 requests. One or two characters are not searched at all: they
  // match most of the library and cost a full walk on the server.
  $effect(() => {
    const query = searchQuery.trim();
    if (query.length < MIN_SEARCH_LENGTH) {
      submittedQuery = "";
      return;
    }
    if (query === submittedQuery) return;
    const timer = setTimeout(() => {
      submittedQuery = query;
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  });

  // Fetch the results for whatever query was submitted. Enter sets
  // `submittedQuery` directly, which skips the minimum-length rule.
  $effect(() => {
    const query = submittedQuery.trim();
    if (!query) {
      searchLibrary("");
      return;
    }

    let cancelled = false;
    searchLibrary(query).then((state) => {
      if (cancelled) return;
      // Open the folders above each hit, but only for the search view.
      setSearchExpanded(state.results.flatMap((hit) => hit.parents));
    });
    return () => {
      cancelled = true;
    };
  });

  /** Run the pending query now instead of waiting for the pause. */
  function submitSearch() {
    // Enter searches exactly what was typed, even a short query.
    submittedQuery = searchQuery.trim();
  }

  // Clearing the query drops the search-only expansion straight away.
  $effect(() => {
    if (searchQuery.trim() === "") setSearchExpanded([]);
  });

  // Added to the tree rows so a match deep inside a collapsed folder is
  // visible without permanently expanding the user's tree.
  // A single set the tree can query: the user's expansion plus the folders
  // opened only to show the current matches. Building a plain Set here keeps
  // the dependency explicit, so the tree re-renders when either source
  // changes (a closure reading the sets later would not be tracked).
  let expandedForDisplay = $derived.by(() => {
    const open = [...new Set([...expandedDirs, ...searchExpanded])];
    return {
      has: (/** @type {string} */ path) => open.includes(path),
    };
  });

  // Hits from the last completed search, grouped by their own path.
  let searchHitPaths = $derived(
    new Set($searchResults.results.map((hit) => hit.path)),
  );

  let showHelpModal = $state(false);

  let showLogViewer = $state(false);

  // A search view is active once a query has actually been sent. Typing
  // without committing (too short, or still pausing) keeps the normal tree.
  let isSearching = $derived(
    searchQuery.trim() !== "" && submittedQuery.trim() !== "",
  );

  // While searching, show only the matches (and the folders leading to them).
  // The full tree otherwise. `$childrenByPath` is read so the view refreshes
  // once the folders above a hit have loaded.
  let filteredTreeData = $derived(
    isSearching
      ? filterTreeToHits(treeData, searchHitPaths, $childrenByPath)
      : treeData,
  );

  // Derived store for sorted tree data
  let sortedTreeData = $derived(
    sortItems(filteredTreeData || [], $sortConfig.by, $sortConfig.direction),
  );

  // ========== TREE KEYBOARD NAVIGATION ==========
  // The cursor is a row path, not a selection: moving it only highlights a row.
  // Enter selects (file -> editor, folder -> toggle) and Ctrl/Cmd+Enter opens
  // the row in the right panel and focuses it.
  let activeRowPath = $state(/** @type {string | null} */ (null));

  // The visible rows, in the order the tree renders them. Same inputs as the
  // tree itself, so the keyboard can never land on a row that is not on screen.
  let visibleRows = $derived(
    flattenVisibleRows(
      sortedTreeData,
      $childrenByPath,
      expandedForDisplay,
      $sortConfig,
    ),
  );

  // Rows the user typed ahead through; reset when they use another key so the
  // next letter starts a new prefix.
  let typeAheadPrefix = "";
  /** @type {ReturnType<typeof setTimeout> | null} */
  let typeAheadTimer = null;
  const TYPE_AHEAD_RESET_MS = 700;

  /**
   * Move the keyboard cursor.
   * @param {string | null} [path]
   */
  function setActiveRow(path) {
    activeRowPath = path ?? null;
  }

  // The dashed cursor outline is a keyboard affordance: after a mouse click the
  // row is already highlighted by the selection, so the outline is hidden until
  // an arrow key moves the cursor again. `onCursor` (a click) hides it; the
  // keyboard actions below show it.
  let cursorIsKeyboard = $state(false);

  /**
   * The row was clicked: move the cursor onto it but keep the outline hidden.
   * @param {string} path
   */
  function handleRowClicked(path) {
    setActiveRow(path);
    cursorIsKeyboard = false;
  }

  // The cursor highlight. A deleted or renamed row may no longer be in the
  // list; a mouse click moves the cursor onto the clicked row (see
  // `onCursor`), so the cursor and the selection agree after a click and only
  // keyboard movement leaves them apart.
  let cursorRowPath = $derived(
    !cursorIsKeyboard
      ? null
      : rowIndexOf(visibleRows, activeRowPath) >= 0
        ? activeRowPath
        : rowIndexOf(visibleRows, selectedFile ?? selectedFolder) >= 0
          ? (selectedFile ?? selectedFolder)
          : null,
  );

  let selectedRowPath = $derived(selectedFile ?? selectedFolder);

  // Roving tabindex: exactly one tree row is in the tab order, so Tab does not
  // walk every row. It follows the selection, else the cursor, else the first
  // row.
  let rovingRowPath = $derived(
    rowIndexOf(visibleRows, selectedRowPath) >= 0
      ? selectedRowPath
      : rowIndexOf(visibleRows, cursorRowPath) >= 0
        ? cursorRowPath
        : (visibleRows[0]?.path ?? null),
  );

  /**
   * @param {number} index
   */
  function focusRowIndex(index) {
    if (index < 0) return;
    const path = visibleRows[index].path;
    cursorIsKeyboard = true;
    setActiveRow(path);
    scheduleRowScroll(path);
  }

  function clearTypeAhead() {
    typeAheadPrefix = "";
    if (typeAheadTimer) {
      clearTimeout(typeAheadTimer);
      typeAheadTimer = null;
    }
  }

  // Scroll the cursor row only when it left the visible area. The selection
  // helpers centre the row, which is right for a click but jumpy while the
  // cursor is held down.
  /** @type {ReturnType<typeof setTimeout> | null} */
  let rowScrollTimer = null;

  /**
   * @param {string} path
   */
  function scheduleRowScroll(path) {
    if (rowScrollTimer) clearTimeout(rowScrollTimer);
    rowScrollTimer = setTimeout(() => {
      rowScrollTimer = null;
      const element = findRowElement(path);
      if (!element || !fileTreeContainer) return;
      const row = element.getBoundingClientRect();
      const panel = fileTreeContainer.getBoundingClientRect();
      if (row.top >= panel.top && row.bottom <= panel.bottom) return;
      element.scrollIntoView({ block: "nearest", inline: "nearest" });
    }, 0);
  }

  /**
   * @param {string} path
   * @returns {string}
   */
  function rowIdFor(path) {
    // Same scheme as TreeNode's rowId (`rowIdPrefix` stays empty).
    return treeRowId(path);
  }

  // DOM ids the rows report. They carry the search prefix while searching, so
  // `aria-activedescendant` can point at the cursor row in either view.
  let renderedRowIds = $state(/** @type {Record<string, string>} */ ({}));
  /**
   * @param {string} path
   * @param {string} id
   */
  function registerRowId(path, id) {
    renderedRowIds[path] = id;
  }

  // The cursor row exists whenever the keyboard is in the tree; the id is only
  // known after the row reports it, so the attribute is absent before that.
  let activeRowId = $derived(
    cursorRowPath ? (renderedRowIds[cursorRowPath] ?? null) : null,
  );

  // Which row currently holds the tree's Tab stop. DOM focus stays on the row
  // the user activated, so a deep selection has to keep its stop even though
  // the roving path (which prefers a top-level row) points elsewhere.
  /** @type {Record<string, boolean>} */
  let renderedTabStops = $state({});

  /**
   * @param {string} path
   * @param {boolean} isTabStop
   */
  function registerTabStop(path, isTabStop) {
    if (isTabStop) renderedTabStops[path] = true;
    else delete renderedTabStops[path];
  }

  let treeHasRowTabStop = $derived(Object.keys(renderedTabStops).length > 0);

  /** Which tree page the keyboard is in, for PgUp/PgDn and the focus ring. */
  let treeIsKeyboardActive = $state(false);

  /** @param {boolean} active */
  function setTreeKeyboardActive(active) {
    treeIsKeyboardActive = active;
  }

  let showSettingsModal = $state(false);

  // Version
  let currentVersion = $state(/** @type {string | null} */ (null));
  let gitSha = $state(/** @type {string | null} */ (null));

  let showFolderOverview = $state(false);

  let isTextDrag = $state(false);

  /**
   * @param {TreeItem[]} nodes
   * @param {string} path
   * @returns {TreeItem | null}
   */
  function findNodeByPath(nodes, path) {
    for (const node of nodes) {
      if (node.path === path) return node;
      const found = findNodeByPath(node.children ?? [], path);
      if (found) return found;
    }
    return null;
  }

  /**
   * Collect audio files under a folder. Folders that the lazy cache has not
   * loaded yet are fetched first, so the recursive overview still sees the
   * whole subtree instead of only the folders the user expanded.
   * @param {TreeItem} node
   * @returns {Promise<FolderAudioFile[]>}
   */
  async function collectAudioFilesRecursively(node) {
    /** @type {FolderAudioFile[]} */
    const result = [];
    const limit = 500; // safety limit

    /**
     * @param {TreeItem} currentNode
     * @param {string} [currentRelativePath]
     */
    async function walk(currentNode, currentRelativePath = "") {
      if (result.length >= limit) return;

      if (currentNode.type === "file" && currentNode.file_type === "audio") {
        const relPath = currentRelativePath || currentNode.name;
        result.push({
          path: currentNode.path,
          name: currentNode.name,
          relativePath: relPath,
        });
      }

      if (currentNode.type !== "directory") return;

      // Prefer the lazy cache; fall back to a nested tree from /api/files.
      /** @type {TreeItem[]} */
      let next = getChildren(currentNode.path);
      if (
        !next.length &&
        currentNode.children == null &&
        currentNode.has_children !== false
      ) {
        try {
          await loadDirectory(currentNode.path);
          next = getChildren(currentNode.path);
        } catch (e) {
          console.warn("Could not load a folder for the overview:", e);
        }
      }
      if (!next.length) {
        next = /** @type {TreeItem[]} */ (currentNode.children ?? []);
      }

      for (const child of next) {
        if (result.length >= limit) break;
        const childRelPath = currentRelativePath
          ? `${currentRelativePath}/${child.name}`
          : child.name;
        await walk(child, childRelPath);
      }
    }

    await walk(node, "");
    return result;
  }

  // Folder overview list. The direct-children case is derived from the tree,
  // so it is correct on the first render after a folder loads; the recursive
  // case fills in the list from the effect below once nested folders arrive.
  let directAudioFiles = $derived.by(() => {
    if (!selectedFolder) return [];
    // Read the reactive cache, not getChildren(): the latter reads a plain
    // module variable, so this list would stay empty when the selected folder
    // finishes loading after the selection changed.
    const children = $childrenByPath.get(selectedFolder) ?? [];
    return children
      .filter((child) => child.type === "file" && child.file_type === "audio")
      .map((child) => ({
        path: child.path,
        name: child.name,
        relativePath: child.name,
      }));
  });

  let recursiveAudioFiles = $state(
    /** @type {{ folderPath: string, files: FolderAudioFile[] } | null} */ (
      null
    ),
  );

  let audioFilesInFolder = $derived(
    $settings.recursiveOverview
      ? // Until the recursive walk finishes, report nothing rather than the
        // direct-only list, which would make the overview fetch the same files
        // twice as the list grows.
        recursiveAudioFiles?.folderPath === selectedFolder
        ? recursiveAudioFiles.files
        : []
      : directAudioFiles,
  );

  $effect(() => {
    if (!selectedFolder || !$settings.recursiveOverview) {
      recursiveAudioFiles = null;
      return;
    }
    const folderPath = selectedFolder;
    // Once the walk for this folder is complete there is nothing left to do.
    if (recursiveAudioFiles?.folderPath === folderPath) return;
    // `treeData` only holds the root entries of the lazy tree, so a nested
    // folder is usually not reachable from it. Fall back to a synthetic node
    // for the selected path; the walk loads that folder (and its subtree) from
    // the cache on demand.
    const folderNode = findNodeByPath(treeData, folderPath) ?? {
      name: folderPath.split("/").pop() ?? folderPath,
      path: folderPath,
      type: "directory",
      has_children: true,
    };

    let cancelled = false;
    collectAudioFilesRecursively(folderNode).then((files) => {
      if (cancelled) return;
      recursiveAudioFiles = { folderPath, files };
      if (files.length >= 500) {
        toast.warning(
          "Folder overview limited to 500 files. Some subfolders may be incomplete.",
        );
      }
    });
    return () => {
      cancelled = true;
    };
  });

  // The direct overview reads the lazy cache, and only an expanded tree row
  // loads a folder. A selected folder that is collapsed — or whose path was
  // just invalidated by a rename or move — therefore has nothing to fetch it,
  // and the overview used to report it as empty. Fetch it while the overview
  // is open; `directAudioFiles` updates when the response lands.
  let directOverviewLoading = $state(false);

  $effect(() => {
    if (!showFolderOverview || !selectedFolder || $settings.recursiveOverview) {
      directOverviewLoading = false;
      return;
    }
    const folderPath = selectedFolder;
    if ($childrenByPath.has(folderPath)) {
      directOverviewLoading = false;
      return;
    }
    directOverviewLoading = true;
    loadDirectory(folderPath)
      .catch((e) => {
        // Keep the empty state instead of a spinner that never ends; the
        // folder row can still be expanded to retry.
        console.warn("Could not load the selected folder:", e);
      })
      .finally(() => {
        if (selectedFolder === folderPath) directOverviewLoading = false;
      });
  });

  // ========== DRAG AND DROP HANDLERS ==========
  // Only `dragenter` arms the overlay; `dragover` merely keeps an active drag
  // alive. Firefox does not always deliver a balanced dragenter/dragleave pair
  // and does not send dragend for drags that started outside the page, so
  // counting leaves used to leave `isDragging` on forever (and a stray
  // dragover kept re-arming it). Every terminal signal (drop, dragend, blur,
  // Esc, a pointer event) clears it outright, and a watchdog clears it if
  // dragover stops.
  /** @type {ReturnType<typeof setInterval> | null} */
  let dragWatchdog = null;
  let lastDragOverAt = 0;
  // Set right after a drop: Firefox can deliver stray dragenter/dragover
  // events *after* the drop (notably when the drop target is a folder row),
  // which re-armed the overlay that had just been cleared.
  let dropGuardUntil = 0;

  // `DataTransfer.types` is an array in current browsers but was a
  // DOMStringList (with `contains`, not `includes`) in older Firefox. Never
  // throw here: an exception in a drag handler skips the state reset and is
  // exactly how the blur used to get stuck.
  /**
   * @param {any} types
   * @param {string} type
   * @returns {boolean}
   */
  function hasType(types, type) {
    if (!types) return false;
    if (typeof types.includes === "function") return types.includes(type);
    if (typeof types.contains === "function") return types.contains(type);
    return Array.from(types).includes(type);
  }

  /**
   * @param {DragEvent} e
   * @returns {boolean}
   */
  function hasFiles(e) {
    return hasType(e?.dataTransfer?.types, "Files");
  }

  function resetDragState() {
    isDragging = false;
    isInternalDrag = false;
    pendingTreeDrag = null;
    draggedTreeItem = null;
    stopTreeAutoScroll();

    if (hoverTimer) {
      clearTimeout(hoverTimer);
      hoverTimer = null;
    }

    if (dragOverElement) {
      dragOverElement.classList.remove("drag-target");
      dragOverElement = null;
    }

    if (treeDragGhost) {
      treeDragGhost.remove();
      treeDragGhost = null;
    }
    if (typeof document !== "undefined") {
      document.body.classList.remove("internal-dragging");
    }

    if (dragWatchdog) {
      clearInterval(dragWatchdog);
      dragWatchdog = null;
    }
  }

  function startDragWatchdog() {
    if (dragWatchdog) return;
    dragWatchdog = setInterval(() => {
      // dragover is repeated every few hundred milliseconds while a drag is
      // actually over the page; if it stops, the drag was dropped elsewhere,
      // cancelled or left the window.
      if (Date.now() - lastDragOverAt > 1500) resetDragState();
    }, 300);
  }

  // The current drag has ended. The short guard keeps late drag events from
  // the browser from switching the overlay back on.
  function endDrag() {
    dropGuardUntil = Date.now() + 1000;
    resetDragState();
  }

  /**
   * @param {DragEvent} e
   */
  function handleDragEnter(e) {
    if (isTextDrag) return;
    if (!hasFiles(e)) return;

    e.preventDefault();
    e.stopPropagation();

    // A stray enter right after a drop must not re-arm the overlay. The drop
    // itself is still allowed (see handleDragOver).
    if (Date.now() < dropGuardUntil) return;
    if (isDragging) return;

    lastDragOverAt = Date.now();
    isDragging = true;
    startDragWatchdog();
  }

  /**
   * Highlight the node under a drag and expand a hovered folder after a short
   * dwell. Shared by native file drags and the pointer-driven tree drag.
   * @param {HTMLElement | null} newTarget
   */
  function setDragTarget(newTarget) {
    if (newTarget === dragOverElement) return;

    if (dragOverElement) {
      dragOverElement.classList.remove("drag-target");
    }
    if (newTarget) {
      newTarget.classList.add("drag-target");
    }
    dragOverElement = newTarget;

    // Reset the expansion timer whenever the target changes
    if (hoverTimer) {
      clearTimeout(hoverTimer);
      hoverTimer = null;
    }

    // If the new target is a folder and not already expanded, start a timer
    if (newTarget && newTarget.hasAttribute("data-folder-path")) {
      const folderPath = newTarget.dataset.folderPath;
      if (folderPath && !expandedDirs.has(folderPath)) {
        hoverTimer = setTimeout(() => {
          toggleDir(folderPath); // Expand the folder
          hoverTimer = null;
        }, 1000); // 1 second delay
      }
    }
  }

  /**
   * @param {DragEvent} e
   */
  function handleDragOver(e) {
    if (isTextDrag) return;

    // Native drags are only external files now; tree moves are pointer-driven.
    if (!hasFiles(e)) return;

    e.preventDefault();
    e.stopPropagation();

    if (isDragging) {
      // dragover keeps the active drag alive; it must never *arm* the
      // overlay, or a stray event after the drag ended re-blurs the app.
      lastDragOverAt = Date.now();
    }

    const eventTarget = e.target instanceof Element ? e.target : null;
    /** @type {HTMLElement | null} */
    const newTarget =
      eventTarget?.closest("[data-folder-path], [data-file-path]") ?? null;
    setDragTarget(newTarget);
  }

  /**
   * @param {DragEvent} e
   */
  function handleDragLeave(e) {
    if (isTextDrag) return;
    e.preventDefault();
    e.stopPropagation();

    // Firefox sends dragleave when the pointer merely moves between child
    // elements, so a leave event is only terminal when the pointer is outside
    // the viewport. Everything else is caught by the drop/pointer handlers or
    // the watchdog.
    const leftWindow =
      e.clientX < 0 ||
      e.clientY < 0 ||
      e.clientX >= window.innerWidth ||
      e.clientY >= window.innerHeight;

    if (leftWindow) endDrag();
  }

  /**
   * Scroll the file tree with the wheel while one of its items is being
   * dragged. The pointer-driven drag keeps normal input, but the wheel may be
   * targeted at the ghost, the panel header or the window rather than the
   * scrolling panel. The window-level capture listener keeps the tree
   * scrolling from wherever the pointer is and prevents the page behind it
   * from scrolling instead.
   * @param {WheelEvent} event
   */
  function handleTreeWheel(event) {
    if (!isInternalDrag || !fileTreeContainer) return;
    // Do not swallow the wheel for the rest of the page when there is nothing
    // to scroll (a short tree, or a horizontal-only wheel).
    if (fileTreeContainer.scrollHeight <= fileTreeContainer.clientHeight) {
      return;
    }
    if (event.deltaY === 0) return;

    event.preventDefault();
    // deltaY is in lines or pages with these deltaMode values, not pixels.
    const step =
      event.deltaMode === 1
        ? 16
        : event.deltaMode === 2
          ? fileTreeContainer.clientHeight
          : 1;
    fileTreeContainer.scrollTop += event.deltaY * step;
  }

  /**
   * The tree node under a point on the page.
   * @param {number} x
   * @param {number} y
   * @returns {HTMLElement | null}
   */
  function treeNodeAtPoint(x, y) {
    if (typeof document.elementFromPoint !== "function") return null;
    const element = document.elementFromPoint(x, y);
    return element instanceof Element
      ? /** @type {HTMLElement | null} */ (
          element.closest("[data-folder-path], [data-file-path]")
        )
      : null;
  }

  /**
   * The tree node under a pointer event. Pointer events already target the
   * element under the cursor, so `event.target` is normally enough; the
   * geometry lookup keeps this working when the target is the window (tests,
   * or a synthetic event).
   * @param {PointerEvent} event
   * @returns {HTMLElement | null}
   */
  function treeNodeAt(event) {
    if (event.target instanceof Element) {
      const direct = event.target.closest(
        "[data-folder-path], [data-file-path]",
      );
      if (direct) return /** @type {HTMLElement} */ (direct);
    }
    return treeNodeAtPoint(event.clientX, event.clientY);
  }

  function stopTreeAutoScroll() {
    if (dragAutoScrollFrame !== null) {
      cancelAnimationFrame(dragAutoScrollFrame);
      dragAutoScrollFrame = null;
    }
  }

  /**
   * Scroll the tree while a dragged item is held near its top or bottom edge.
   * The native drag used to do this itself; a pointer drag has to implement it.
   * The loop keeps running while the pointer is still so the rows keep moving,
   * and re-evaluates the drop target because the content moves underneath it.
   */
  function treeAutoScrollStep() {
    dragAutoScrollFrame = null;
    if (!isInternalDrag || !fileTreeContainer) return;

    const rect = fileTreeContainer.getBoundingClientRect();
    if (
      dragPointerX < rect.left ||
      dragPointerX > rect.right ||
      dragPointerY < rect.top ||
      dragPointerY > rect.bottom
    ) {
      return;
    }

    const edge = Math.min(40, rect.height / 4);
    /** @type {number} */
    let speed = 0;
    if (dragPointerY < rect.top + edge) {
      speed = -18 * ((rect.top + edge - dragPointerY) / edge);
    } else if (dragPointerY > rect.bottom - edge) {
      speed = 18 * ((dragPointerY - (rect.bottom - edge)) / edge);
    }
    if (speed === 0) return;

    const maxScroll =
      fileTreeContainer.scrollHeight - fileTreeContainer.clientHeight;
    if (maxScroll <= 0) return;

    const previous = fileTreeContainer.scrollTop;
    const next = Math.min(maxScroll, Math.max(0, previous + speed));
    if (next === previous) return;
    fileTreeContainer.scrollTop = next;

    setDragTarget(treeNodeAtPoint(dragPointerX, dragPointerY));
    dragAutoScrollFrame = requestAnimationFrame(treeAutoScrollStep);
  }

  function scheduleTreeAutoScroll() {
    if (
      dragAutoScrollFrame !== null ||
      !isInternalDrag ||
      typeof requestAnimationFrame !== "function"
    ) {
      return;
    }
    dragAutoScrollFrame = requestAnimationFrame(treeAutoScrollStep);
  }

  /**
   * Arm a pointer-driven move when a tree row is pressed. The drag only starts
   * after a few pixels of movement so normal clicks keep working.
   * @param {PointerEvent} event
   */
  function handleTreePointerDown(event) {
    if (event.button !== 0 || event.pointerType === "touch") return;
    // A new press starts a new interaction; any pending click suppression is
    // stale by now.
    suppressTreeClick = false;

    if (
      event.target instanceof Element &&
      event.target.closest("input, textarea, button, [contenteditable='true']")
    ) {
      return;
    }

    const node = treeNodeAt(event);
    if (!node) return;
    const path =
      node.getAttribute("data-file-path") ??
      node.getAttribute("data-folder-path");
    if (!path) return;
    // TreeNode shows an input instead of the label while renaming; the row
    // must not turn into a drag target then.
    if ($renamingPath === path) return;

    pendingTreeDrag = {
      path,
      type: node.hasAttribute("data-file-path") ? "file" : "directory",
      name: path.split("/").pop() ?? path,
      startX: event.clientX,
      startY: event.clientY,
      pointerId: event.pointerId,
    };
  }

  /**
   * @param {PointerEvent} event
   */
  function beginTreeDrag(event) {
    if (!pendingTreeDrag) return;
    draggedTreeItem = {
      path: pendingTreeDrag.path,
      type: pendingTreeDrag.type,
      name: pendingTreeDrag.name,
    };
    pendingTreeDrag = null;
    isInternalDrag = true;
    dragPointerX = event.clientX;
    dragPointerY = event.clientY;

    document.body.classList.add("internal-dragging");
    document.getSelection()?.removeAllRanges();

    const ghost = document.createElement("div");
    ghost.className = "tree-drag-ghost";
    ghost.textContent = draggedTreeItem.name;
    ghost.style.left = `${event.clientX}px`;
    ghost.style.top = `${event.clientY}px`;
    document.body.appendChild(ghost);
    treeDragGhost = ghost;

    setDragTarget(treeNodeAt(event));
    scheduleTreeAutoScroll();
  }

  /**
   * @param {PointerEvent} event
   */
  function handleTreePointerMove(event) {
    if (!pendingTreeDrag && !isInternalDrag) return;

    if (!isInternalDrag) {
      if (!pendingTreeDrag || pendingTreeDrag.pointerId !== event.pointerId) {
        return;
      }
      // Keep the browser from starting a text selection while the pointer is
      // held down, even before the drag threshold is crossed.
      event.preventDefault();
      const dx = event.clientX - pendingTreeDrag.startX;
      const dy = event.clientY - pendingTreeDrag.startY;
      if (dx * dx + dy * dy < 25) return;
      beginTreeDrag(event);
      return;
    }

    event.preventDefault();
    dragPointerX = event.clientX;
    dragPointerY = event.clientY;
    if (treeDragGhost) {
      treeDragGhost.style.left = `${event.clientX}px`;
      treeDragGhost.style.top = `${event.clientY}px`;
    }
    setDragTarget(treeNodeAt(event));
    scheduleTreeAutoScroll();
  }

  /**
   * @param {PointerEvent} event
   */
  function handleTreePointerUp(event) {
    pendingTreeDrag = null;
    if (!isInternalDrag) return;

    // The drag is over, so the browser's follow-up click must not select or
    // toggle whatever the item was dropped on.
    suppressTreeClick = true;

    const item = draggedTreeItem;
    const targetNode = treeNodeAt(event);
    const targetPath =
      targetNode?.getAttribute("data-file-path") ??
      targetNode?.getAttribute("data-folder-path") ??
      "";
    const targetFolder = targetNode?.getAttribute("data-folder-path") ?? "";
    // The old native drop moved an item to the library root whenever it was
    // released outside a tree row, including the File Browser header. Keep
    // that: the only real cancel is a release outside the app window.
    const insideApp =
      !!appContainer &&
      event.target instanceof Node &&
      appContainer.contains(event.target);

    resetDragState();

    if (!item) return;
    if (!targetNode && !insideApp) return;

    // Dropped directly on itself (a file row or its own folder row).
    if (targetPath === item.path) {
      toast.warning("Cannot move an item into itself");
      return;
    }

    if (item.type === "directory") {
      if (targetFolder.startsWith(`${item.path}/`)) {
        toast.warning("Cannot move a folder into its own subfolder");
        return;
      }
    }

    // Dropping an item beside itself is a no-op rather than an API round trip.
    const parent = item.path.includes("/")
      ? item.path.slice(0, item.path.lastIndexOf("/"))
      : "";
    if (targetFolder === parent) return;

    // A drag is not a click, so nothing may have been selected or focused. Put
    // the keyboard cursor on the item that was moved so F2/Delete act on it.
    // When a *different* row is selected the cursor stays with that selection:
    // dragging a fresh copy while the original is highlighted must not leave
    // F2/Delete pointing at a row the user does not see as selected.
    const selection = selectedFile ?? selectedFolder;
    if (!selection || selection === item.path) {
      cursorIsKeyboard = false;
      setActiveRow(item.path);
    }
    handleMove(item.path, targetFolder);
  }

  function handleTreePointerCancel() {
    pendingTreeDrag = null;
    if (isInternalDrag) resetDragState();
  }

  /**
   * @param {DragEvent} e
   */
  function handleDrop(e) {
    // End the drag state before anything else: the rest of this handler can
    // throw (missing DataTransfer, unreadable entries) and a stuck blur is
    // far worse than a dropped upload.
    resetDragState();

    if (isTextDrag) return;
    e.preventDefault();
    e.stopPropagation();

    // Native drops are external uploads; tree moves end in handleTreePointerUp.
    if (!hasFiles(e)) return;

    // --- External upload ---
    const items = Array.from(e.dataTransfer?.items ?? []);
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (!items.length && !files.length) return;

    // Determine the target folder: the hovered folder, the parent folder of a
    // hovered file, or the library root.
    let targetPath = "";
    const eventTarget = e.target instanceof Element ? e.target : null;
    /** @type {HTMLElement | null} */
    const dropTarget = eventTarget?.closest("[data-folder-path]") ?? null;
    if (dropTarget) {
      targetPath = dropTarget.dataset.folderPath ?? "";
    } else {
      /** @type {HTMLElement | null} */
      const fileTarget = eventTarget?.closest("[data-file-path]") ?? null;
      if (fileTarget) {
        targetPath = fileTarget.dataset.folderPath ?? "";
      }
    }

    // webkitGetAsEntry() is only valid while the drop event is still being
    // dispatched, so resolve the entries before handing off to the async
    // upload queue.
    const entries = items
      .map((item) => {
        try {
          return item.webkitGetAsEntry?.();
        } catch {
          return null;
        }
      })
      .filter((entry) => entry !== null);

    // The conflict index needs the target folder loaded; the drop event is
    // still valid here, so collect the entries first and read the folder after.
    existingIndexFor(targetPath).then((existing) => {
      startDrop({
        entries,
        files,
        targetPath,
        existing,
        conflict: $settings.uploadDuplicates || "skip-identical",
        onComplete: () => refreshFolders(targetPath),
      }).catch((error) => {
        console.error("Upload failed:", error);
        toast.error(
          `Upload failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    });
  }

  /**
   * @param {Event} event
   */
  async function handleFolderInput(event) {
    const input = /** @type {HTMLInputElement} */ (event.target);
    const files = Array.from(input.files || []);
    input.value = ""; // allow picking the same folder twice
    if (!files.length) return;

    const targetPath = selectedFolder || "";
    const existing = await existingIndexFor(targetPath);
    startDrop({
      files,
      targetPath,
      existing,
      conflict: $settings.uploadDuplicates || "skip-identical",
      onComplete: () => refreshFolders(targetPath),
    }).catch((error) => {
      console.error("Upload failed:", error);
      toast.error(
        `Upload failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }

  // ========== LOAD FILE TREE ==========
  async function loadFileTree() {
    isLoading = true;
    error = "";
    try {
      await loadTree();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      toast.error(`Failed to load files: ${error}`);
    } finally {
      isLoading = false;
    }
  }

  /**
   * Reload the folders a mutation touched. Unknown folders are loaded lazily
   * when expanded, so only already-visible ones need a refresh.
   * @param {...string} paths
   */
  async function refreshFolders(...paths) {
    try {
      await refreshDirectories(paths);
      error = "";
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      toast.error(`Failed to refresh files: ${error}`);
    }
  }

  /**
   * Children of a folder for the upload conflict check. Loads the folder when
   * the user targets one that has not been expanded yet, so an existing file
   * is still detected.
   * @param {string} path
   * @returns {Promise<Map<string, number | undefined>>}
   */
  async function existingIndexFor(path) {
    if (!path) return buildExistingIndex(treeData);
    try {
      await loadDirectory(path);
    } catch (e) {
      // A missing or unreadable target folder just means "nothing there"; the
      // upload request reports the real error.
      console.warn("Could not preload the upload target:", e);
    }
    return buildExistingIndex(getChildren(path));
  }

  // ========== TREE HANDLERS ==========
  /**
   * @param {string} path
   */
  function toggleDir(path) {
    if (expandedDirs.has(path)) {
      expandedDirs.delete(path);
    } else {
      expandedDirs.add(path);
    }
  }

  /**
   * @param {string} path
   */
  function selectFile(path) {
    selectedFile = path;
    selectedFolder = null;
  }

  // A newer load supersedes an older one; without this a slow blob download
  // could finish after a newer track was selected and overwrite it.
  let audioLoadRequest = 0;
  // The token request of the load in progress. On a throttled link it can sit
  // behind the previous track's range requests for seconds; a new selection
  // aborts it so the stale load cannot win later.
  /** @type {AbortController | null} */
  let audioTokenController = null;

  /**
   * @param {string} filePath
   * @param {{ startTime?: number, autoplay?: boolean, recoveryAttempt?: number }} [options]
   */
  async function loadAudioFileNow(filePath, options = {}) {
    const requestId = ++audioLoadRequest;
    audioTokenController?.abort();
    audioTokenController = null;
    // `mode` records the requested mode even if streaming falls back to a blob,
    // so the selection effect does not retry the same file in a loop.
    const mode = $settings.rangeStreaming ? "stream" : "blob";
    const name = filePath.split(/[\\/]/).pop() || filePath;

    try {
      // Clean up previous blob URL if any
      if (audioFile?.url?.startsWith("blob:")) {
        URL.revokeObjectURL(audioFile.url);
      }

      /** @type {string | null} */
      let url = null;
      /** @type {string | undefined} */
      let type;

      if (mode === "stream") {
        const controller = new AbortController();
        audioTokenController = controller;
        try {
          const tokenResponse = await fetch("/api/audio-token", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ path: filePath }),
            signal: controller.signal,
          });
          if (!tokenResponse.ok) {
            throw new Error(
              await readApiError(
                tokenResponse,
                "Could not create an audio stream link",
              ),
            );
          }
          const payload = await tokenResponse.json();
          if (!payload?.token) {
            throw new Error("The server did not return an audio token");
          }
          url = `/api/audio/stream?token=${encodeURIComponent(payload.token)}`;
        } catch (err) {
          // A newer selection aborted this one; it takes over, so neither a
          // warning nor a blob fallback belongs to the user here.
          if (controller.signal.aborted) return;
          console.error("loadAudioFile stream error:", err);
          toast.warning(
            `Streaming is unavailable; loading the whole file instead (${err instanceof Error ? err.message : String(err)})`,
          );
        } finally {
          if (audioTokenController === controller) audioTokenController = null;
        }
      }

      if (!url) {
        const response = await fetch(
          `/api/audio?path=${encodeURIComponent(filePath)}`,
        );

        if (!response.ok) {
          throw new Error(
            await readApiError(response, "Could not load the audio file"),
          );
        }

        const contentType = response.headers.get("content-type");
        if (!contentType || !contentType.startsWith("audio/")) {
          console.error("Unexpected audio content type:", contentType);
          throw new Error(
            `Expected an audio file but received ${contentType || "an unknown content type"}`,
          );
        }

        const blob = await response.blob();
        url = URL.createObjectURL(blob);
        type = blob.type;
      }

      if (requestId !== audioLoadRequest) {
        // A newer selection already won; do not leak the blob URL we just made.
        if (url.startsWith("blob:")) URL.revokeObjectURL(url);
        return;
      }

      audioFile = {
        url,
        name,
        originalName: filePath,
        type,
        mode,
        ...(Number.isFinite(options.startTime)
          ? { startTime: options.startTime }
          : {}),
        ...(options.autoplay ? { autoplay: true } : {}),
        ...(Number.isFinite(options.recoveryAttempt)
          ? { recoveryAttempt: options.recoveryAttempt }
          : {}),
      };
    } catch (err) {
      if (requestId !== audioLoadRequest) return;
      if (err instanceof Error && err.name === "AbortError") return;
      toast.error(
        `Failed to load audio file: ${err instanceof Error ? err.message : String(err)}`,
      );
      console.error("loadAudioFile error:", err);
    }
  }

  // ========== STREAM-SAFE METADATA WRITES ==========
  // Writing tags replaces the file on disk, which can invalidate the range
  // request the player is using. In stream mode the player is paused before a
  // write to the playing file and reloaded afterwards at the same position.
  // The check lives in the fetch wrapper so every editor, fetcher and addon
  // path is covered without each one having to announce a save.
  const METADATA_WRITE_ENDPOINTS = new Set([
    "/api/metadata/file",
    "/api/metadata/folder",
    "/api/metadata/folder/current",
    "/api/metadata/field/delete",
    "/api/metadata/picture/file",
    "/api/metadata/picture/url",
    "/api/metadata/picture/url/folder",
    "/api/metadata/picture/url/folder/current",
    "/api/metadata/picture/delete",
  ]);
  // A batch (applying a whole album) is many sequential requests. Wait for a
  // short quiet period so the player stops once instead of once per field.
  const STREAM_RESUME_DELAY_MS = 300;
  // Clearing the element's source leaves it loading until it fires `emptied`.
  // A new `src` assigned before that is dropped, so wait for the event.
  const STREAM_SOURCE_RELEASE_TIMEOUT_MS = 1000;
  let metadataWriteDepth = 0;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let streamResumeTimer = null;
  /** @type {{ path: string, time: number, playing: boolean } | null} */
  let pendingStreamResume = null;

  /**
   * Return the file or folder path a metadata write targets, or null when the
   * request is not a tag write.
   * @param {string | URL | Request} url
   * @param {RequestInit} [options]
   * @returns {string | null}
   */
  function metadataWritePath(url, options) {
    const method = (options?.method || "GET").toUpperCase();
    if (method === "GET" || method === "HEAD") return null;

    let href;
    if (typeof url === "string") href = url;
    else if (typeof Request !== "undefined" && url instanceof Request) {
      href = url.url;
    } else href = String(url);

    const target = href.split("?")[0];
    if (!METADATA_WRITE_ENDPOINTS.has(target)) return null;

    const body = options?.body;
    if (typeof body === "string") {
      try {
        const parsed = JSON.parse(body);
        return typeof parsed?.path === "string" ? parsed.path : null;
      } catch {
        return null;
      }
    }
    if (typeof FormData !== "undefined" && body instanceof FormData) {
      const path = body.get("path");
      return typeof path === "string" ? path : null;
    }
    return null;
  }

  /**
   * True when a write target is the playing file itself or a folder that
   * contains it.
   * @param {string} target
   * @param {string} file
   * @returns {boolean}
   */
  function pathContainsFile(target, file) {
    if (!target || !file) return false;
    if (target === "/" || target === "") return true;
    const folder = target.replace(/\/+$/, "");
    return file === folder || file.startsWith(`${folder}/`);
  }

  /**
   * @param {string} path
   * @returns {boolean} Whether this request paused the player.
   */
  function pauseStreamingForMetadataWrite(path) {
    if (!$settings.rangeStreaming || audioFile?.mode !== "stream") return false;
    if (!pathContainsFile(path, audioFile.originalName)) return false;

    // A new request extends the current pause window.
    if (streamResumeTimer !== null) {
      clearTimeout(streamResumeTimer);
      streamResumeTimer = null;
    }

    if (metadataWriteDepth === 0 && !pendingStreamResume) {
      const state = playerComponent?.capturePlaybackState?.();
      pendingStreamResume = {
        path: audioFile.originalName,
        time: state?.time ?? 0,
        playing: Boolean(state?.playing),
      };
      playerComponent?.stop?.();
    }

    metadataWriteDepth += 1;
    return true;
  }

  function resumeStreamingAfterMetadataWrite() {
    metadataWriteDepth = Math.max(0, metadataWriteDepth - 1);
    if (metadataWriteDepth > 0) return;

    if (streamResumeTimer !== null) clearTimeout(streamResumeTimer);
    streamResumeTimer = setTimeout(() => {
      streamResumeTimer = null;
      const resume = pendingStreamResume;
      pendingStreamResume = null;
      if (!resume) return;
      // The user may have logged out, disabled streaming or selected another
      // track while the save was running; do not pull playback back.
      if (!$isAuthenticated || !$settings.rangeStreaming) return;
      if (audioFile?.mode !== "stream") return;
      if (audioFile.originalName !== resume.path) return;

      reloadAudioAt(resume.path, {
        startTime: resume.time,
        autoplay: resume.playing,
      });
    }, STREAM_RESUME_DELAY_MS);
  }

  /**
   * A stream failed mid-playback (for example an expired token). Re-mint the
   * token and resume once; `recoveryAttempt` on the audioFile caps retries so a
   * genuinely broken file cannot loop.
   * @param {Event} event
   */
  async function handleStreamPlaybackError(event) {
    const detail =
      /** @type {CustomEvent<{ path: string, time: number, playing: boolean, recoveryAttempt: number }>} */ (
        event
      ).detail;

    if (!$isAuthenticated || !$settings.rangeStreaming || !detail?.path) return;
    // Only a failure of the source that is loaded now is actionable. A stall
    // event from the previous file can arrive after a new one has been
    // selected, and reloading the old path at its old position would yank the
    // player back to it.
    if (audioFile?.originalName !== detail.path) return;
    if (audioFile?.mode !== "stream") return;
    if ((audioFile.recoveryAttempt ?? 0) >= 1) return;
    if (streamReloadPending) return;

    try {
      streamReloadPending = true;
      await loadAudioFile(detail.path, {
        startTime: detail.time,
        autoplay: detail.playing,
        recoveryAttempt: detail.recoveryAttempt,
      });
    } finally {
      streamReloadPending = false;
    }
  }

  /**
   * The player aborted its source for a seek. Wait until it can start another:
   * clearing the source leaves the element loading until it fires `emptied`,
   * and assigning a new `src` before that is ignored, which is exactly how a
   * file switch made during a stuck seek used to show no new request.
   * @returns {Promise<void>}
   */
  function waitForPlayerEmpty() {
    return new Promise((resolve) => {
      const player = playerComponent?.getMediaElement?.();
      if (!player) return resolve();
      // A source released for a seek restart is gone, and the element reports
      // that state as loading, idle or nothing at all depending on where it is
      // in releasing it. `emptied` may not come for it either, so waiting
      // would only reach the fallback below and leave the player silent for a
      // second. A source that is gone can take the new one right away.
      if (!player.getAttribute?.("src")) return resolve();
      if (player.networkState !== 2 /* NETWORK_LOADING */) return resolve();

      /** @type {ReturnType<typeof setTimeout> | null} */
      let timer = null;
      const done = () => {
        if (timer !== null) clearTimeout(timer);
        player.removeEventListener("emptied", done);
        resolve();
      };
      player.addEventListener("emptied", done);
      // Not every engine fires `emptied` for a cleared source.
      timer = setTimeout(done, STREAM_SOURCE_RELEASE_TIMEOUT_MS);
    });
  }

  /**
   * @param {string} path
   * @param {{ startTime?: number, autoplay?: boolean, recoveryAttempt?: number }} [options]
   * @returns {Promise<void>}
   */
  async function loadAudioFile(path, options = {}) {
    await waitForPlayerEmpty();
    return loadAudioFileNow(path, options);
  }

  /**
   * Play the same track again at a position the player already applied to its
   * (now cleared) source.
   * @param {string} path
   * @param {{ startTime: number, autoplay: boolean, recoveryAttempt?: number }} options
   * @returns {Promise<void>}
   */
  async function reloadAudioAt(path, options) {
    await waitForPlayerEmpty();
    if (path !== selectedFile) return;
    // Another load took the selection while this one waited. Starting a second
    // one would abort it, so the newest request is the one that continues.
    return loadAudioFileNow(path, options);
  }

  /**
   * The player dropped its source because a seek arrived while the stream was
   * still loading. Start the same file again at that position, after any file
   * switch the user made meanwhile has had its chance to win.
   * @param {{ path: string, time: number, playing: boolean }} detail
   */
  async function handleStreamSeekRequest(detail) {
    if (!$isAuthenticated || !$settings.rangeStreaming || !detail?.path) {
      return;
    }
    if (audioFile?.originalName !== detail.path) {
      return;
    }
    if (audioFile?.mode !== "stream") {
      return;
    }

    // Selecting the same file again is what recovers a stalled stream, and the
    // user has no way to do it: the file browser only reacts to another file.
    // So a request the player makes while it waits for a source is answered
    // for as long as the user keeps asking, not once.
    await reloadAudioAt(detail.path, {
      startTime: detail.time,
      autoplay: detail.playing,
    });
  }

  // Subscribe to the player's seek announcements. A callback instead of a DOM
  // event: an event would re-enter the player while `seekToTime` is still
  // running, and the second restart would abort the first one's source.
  $effect(() => {
    if (!playerComponent) return;
    const unsubscribe = playerComponent.onStreamSeekRequest(
      handleStreamSeekRequest,
    );
    return () => {
      unsubscribe();
    };
  });

  // Function to handle folder selection
  /**
   * @param {string} path
   */
  function selectFolder(path) {
    selectedFolder = path;
    selectedFile = null;
  }

  // ========== RESIZE HANDLERS ==========
  function startResize() {
    isResizing = true;
    document.body.classList.add("resizing"); // Add class to body for global text selection prevention
    document.addEventListener("mousemove", handleResize);
    document.addEventListener("mouseup", stopResize);
  }

  /**
   * @param {MouseEvent} e
   */
  function handleResize(e) {
    if (!isResizing) return;
    e.preventDefault(); // Prevent default behaviors

    const container = document.querySelector(".split-container");
    if (!container) return;

    const containerRect = container.getBoundingClientRect();
    let newWidth =
      ((e.clientX - containerRect.left) / containerRect.width) * 100;

    // Clamp between 20% and 80%
    newWidth = Math.min(80, Math.max(20, newWidth));
    leftPanelWidth = newWidth;
  }

  function stopResize() {
    isResizing = false;
    document.body.classList.remove("resizing");
    document.removeEventListener("mousemove", handleResize);
    document.removeEventListener("mouseup", stopResize);
  }

  // ========== KEYBOARD HANDLING ==========
  /**
   * F2 / Delete. The navigation keys are handled per row; both read the same
   * cursor, so the shortcuts act on the row the keyboard is on.
   * @param {KeyboardEvent} e
   */
  function handleShortcutKeyDown(e) {
    // Space is the player key everywhere, so it is checked before the shared
    // guard: that guard treats a <select> like a typing field, which would
    // leave Space opening the dropdown instead of playing. Space is ignored
    // only where it types a character, operates a control natively, or another
    // dialog owns the keyboard. The lyrics editor opts back in because Space
    // controls playback there instead of the focused button.
    // `preventDefault` also stops the browser activating a focused button,
    // which would make a keyboard user re-open the dialog they just closed;
    // buttons are activated with Enter instead.
    if (e.key === " ") {
      const overlayOpen = isOverlayOpen();
      if (
        spaceBelongsToControl(e.target) ||
        (overlayOpen && !topDialogTakesPlayerSpace())
      )
        return;
      e.preventDefault();
      if ($settings.enablePlayer) void playerComponent?.togglePlay();
      return;
    }

    if (shouldIgnoreShortcut(e)) return;

    // Rename and delete act on the row the keyboard is on, which may differ
    // from the selection while the cursor is being moved.
    const rowPath =
      rowIndexOf(visibleRows, activeRowPath) >= 0 ? activeRowPath : null;
    const target = rowPath ?? selectedFile ?? selectedFolder;

    if (e.key === "F2" && target) {
      e.preventDefault();
      renamingPath.set(target);
      return;
    }

    if ($settings.allowDeleteKey && e.key === "Delete" && target) {
      // A plain Delete only reaches here from the tree or the page background.
      // Never delete a file while the keyboard is inside the editor or the
      // other viewer panels: Ctrl+Delete there is the tag delete, and focus
      // that fell out of a removed tag must not escalate to the whole file.
      const active = document.activeElement;
      const fromEditor =
        (active instanceof Element && !!active.closest(".right-panel")) ||
        (e.target instanceof Element && !!e.target.closest(".right-panel"));
      if (fromEditor) return;
      e.preventDefault();
      handleDelete(target);
    }
  }

  /**
   * Whether Space types a character, so the player must leave it alone.
   *
   * Only text entry qualifies. A button or link is activated with Enter, and a
   * select opens with Enter or the arrow keys, so Space stays the player key
   * there. Sliders are excluded too: Space did nothing on a range input, so
   * leaving it reserved only silenced playback after touching the volume
   * (T-19).
   * @param {EventTarget | null} target
   * @returns {boolean}
   */
  function spaceBelongsToControl(target) {
    if (!(target instanceof Element)) return false;
    return !!target.closest(
      "textarea, input[type='text'], input[type='search'], input[type='number'], input[type='email'], input[type='url'], input[type='password'], input:not([type]), [contenteditable='true'], [role='textbox']",
    );
  }

  /**
   * Open a row in the right panel. Folders show their overview; files open in
   * the editor/viewer the selection routes to.
   * @param {string} path
   */
  function activateRow(path) {
    const row = visibleRows[rowIndexOf(visibleRows, path)];
    if (!row) return;
    setActiveRow(path);
    if (row.type === "directory") {
      selectFolder(path);
      return;
    }
    if (selectedFile !== path) selectFile(path);
  }

  /**
   * Open a row and move keyboard focus into the panel that shows it. This is
   * the "switch to the editor" shortcut: the tree keeps its cursor, so the
   * next Shift+Tab or click returns to the same place.
   * @param {string} path
   */
  async function activateRowInEditor(path) {
    const row = visibleRows[rowIndexOf(visibleRows, path)];
    if (!row || row.type !== "file") return;
    activateRow(path);
    await tick();
    const field = rightPanel?.querySelector("input, textarea, select") ?? null;
    /** @type {HTMLElement | null} */ (field)?.focus();
  }

  const PAGE_ROW_ESTIMATE = 12;

  // The two panels are one keyboard area: Ctrl/Cmd+Shift+E moves focus between
  // them from anywhere in the app (except while typing or in a modal), so the
  // editor is one shortcut away from the tree and back.
  const SWITCH_PANEL_KEY = "e";

  /**
   * Focus the file tree's current row (opening the tree if it was closed).
   * @param {string | null} [path]
   */
  function focusTree(path = activeRowPath ?? selectedFile ?? selectedFolder) {
    setTreeKeyboardActive(true);
    if (!visibleRows.length) return;
    const index = rowIndexOf(visibleRows, path);
    const target = index >= 0 ? index : firstRow(visibleRows);
    if (index < 0) focusRowIndex(target);
    scheduleRowScroll(visibleRows[target]?.path ?? "");
    focusTreeRow(visibleRows[target]?.path ?? null);
  }

  /** Focus the first control of the right panel, or the panel itself. */
  async function focusRightPanel() {
    await tick();
    const field = rightPanel?.querySelector("input, textarea, select") ?? null;
    /** @type {HTMLElement | null} */ (field)?.focus();
    if (!field) /** @type {HTMLElement | null} */ (rightPanel)?.focus();
  }

  /** @param {KeyboardEvent} e */
  function handleSwitchPanel(e) {
    if (!(e.ctrlKey || e.metaKey) || !e.shiftKey) return;
    if (e.key.toLowerCase() !== SWITCH_PANEL_KEY) return;
    // The key works from a text field too: it is the way back to the tree.
    // A modal or the rename input owns its keyboard entirely.
    if (isOverlayOpen()) return;
    e.preventDefault();
    // Where the key was pressed decides the direction: the row or panel for
    // the right panel, anything else for the tree.
    const target = e.target instanceof Element ? e.target : null;
    const inTree = target?.closest(".file-tree-panel");
    if (inTree) {
      focusRightPanel();
    } else {
      focusTree();
    }
  }

  /**
   * Tree navigation keys. A row forwards its own keys through `onRowKeys`, and
   * the panel forwards keys pressed on it; the action is always relative to a
   * visible row, because the row under the selection is not necessarily the
   * one the cursor is on.
   * @param {string} path row the key was pressed on
   * @param {KeyboardEvent} e
   */
  function handleTreeNavigation(path, e) {
    if (!path || shouldIgnoreShortcut(e)) return;
    if (!e.target || !(e.target instanceof Element)) return;
    if (e.target.closest("input, textarea, select, button")) return;
    // Only the tree or one of its rows owns these keys; the window listener
    // exists to keep focus and cursor in step, not to act on its own.
    if (!e.target.closest(".file-tree-panel") && e.target !== e.currentTarget) {
      return;
    }

    setTreeKeyboardActive(true);
    // A key on the panel starts from the row passed in; a key on a row starts
    // from that row. Either way the action is relative to a visible row.
    const index = rowIndexOf(visibleRows, path);
    if (index < 0) return;
    const row = visibleRows[index];

    // Alt+Enter, Shift+F10 or the context-menu key. A row handles its own (it
    // owns the anchor position); this catches the key on the panel itself,
    // where no row is focused, and opens the cursor row's menu.
    if (
      e.key === "ContextMenu" ||
      (e.key === "F10" && e.shiftKey && !e.ctrlKey) ||
      (e.key === "Enter" && e.altKey && !e.ctrlKey && !e.metaKey)
    ) {
      if (e.target === e.currentTarget) {
        e.preventDefault();
        // The rendered ids carry the search prefix, so ask the rows rather
        // than rebuilding the id here.
        const rowId = renderedRowIds[row.path] ?? treeRowId(row.path);
        const box = document.getElementById(rowId)?.getBoundingClientRect();
        contextMenu.set({
          isOpen: true,
          path: row.path,
          x:
            box && box.width ? box.left + box.width / 2 : window.innerWidth / 2,
          y:
            box && box.height
              ? box.top + box.height / 2
              : window.innerHeight / 2,
          type: row.type,
          mode: "keyboard",
        });
      }
      return;
    }

    if (e.ctrlKey || e.metaKey) {
      // Rows forward their own Ctrl/Cmd+Enter (see TreeNode); the window-level
      // handler may also see it, so a repeated call must be a no-op.
      if (e.key === "Enter" && row.type === "file") {
        e.preventDefault();
        clearTypeAhead();
        activateRowInEditor(row.path);
      }
      return;
    }

    /** @param {number} next */
    const move = (next) => {
      if (next < 0) return;
      e.preventDefault();
      clearTypeAhead();
      // `next === index` is not a no-op: the reference row may be the selection
      // rather than the cursor, which still has to move onto it.
      focusRowIndex(next);
    };

    switch (e.key) {
      case "ArrowDown":
        move(stepRow(visibleRows, index, 1));
        return;
      case "ArrowUp":
        move(stepRow(visibleRows, index, -1));
        return;
      case "PageDown":
      case "PageUp":
        jumpPage(row, index, e.key === "PageDown" ? 1 : -1, e);
        return;
      case "Home":
        move(firstRow(visibleRows));
        return;
      case "End":
        move(lastRow(visibleRows));
        return;
      case "ArrowRight":
        if (row.type === "directory") {
          if (!row.expanded && row.hasChildren) {
            e.preventDefault();
            clearTypeAhead();
            setActiveRow(row.path);
            toggleDir(row.path);
          } else if (row.expanded) {
            move(firstChildRow(visibleRows, index));
          } else {
            // Nothing to open: stay put rather than doing something unexpected.
            e.preventDefault();
          }
        }
        return;
      case "ArrowLeft": {
        if (row.type === "directory" && row.expanded) {
          e.preventDefault();
          clearTypeAhead();
          toggleDir(row.path);
        } else {
          move(parentRow(visibleRows, index));
        }
        return;
      }
      case "Enter":
        e.preventDefault();
        clearTypeAhead();
        setActiveRow(row.path);
        if (row.type === "directory") {
          toggleDir(row.path);
        } else {
          activateRow(row.path);
        }
        return;
      default:
        break;
    }

    // A double-click opens a control (or selects a row) for typing; a single
    // click is navigation, and a letter then jumps to a matching name.
    if (
      isTypeAheadKey(e) &&
      get(treeFocusMode) === "navigation" &&
      fileTreeContainer?.contains(e.target)
    ) {
      e.preventDefault();
      typeAheadPrefix += e.key;
      if (typeAheadTimer) clearTimeout(typeAheadTimer);
      typeAheadTimer = setTimeout(() => {
        typeAheadTimer = null;
        typeAheadPrefix = "";
      }, TYPE_AHEAD_RESET_MS);
      const match = findByPrefix(visibleRows, typeAheadPrefix, index);
      if (match >= 0) focusRowIndex(match);
    }
  }

  /**
   * A page jump crosses folders, so it may need rows that are not open. Open
   * what the next page hides, fetch what is missing, and move once the rows
   * exist. This is why the list the cursor walks is not limited to what is
   * currently expanded: a collapsed tree would otherwise be barely navigable.
   * @param {import("./utils/tree.utils.js").VisibleRow} row
   * @param {number} index
   * @param {1 | -1} direction
   * @param {KeyboardEvent} e
   */
  function jumpPage(row, index, direction, e) {
    e.preventDefault();
    clearTypeAhead();
    // The list is exactly what is on screen, so a page is a fixed number of
    // rows in that list. Home and End reach the ends of it.
    const from = rowIndexOf(visibleRows, row.path);
    const start = from < 0 ? index : from;
    focusRowIndex(pageRow(visibleRows, start, PAGE_ROW_ESTIMATE, direction));
  }

  /**
   * @param {string} path
   * @returns {HTMLElement | null}
   */
  function findRowElement(path) {
    return document.getElementById(rowIdFor(path));
  }

  /**
   * Move DOM focus to the cursor row so the next key lands on it. Uses
   * `preventScroll` because the cursor scrolls itself into view.
   * @param {string | null} path
   */
  function focusTreeRow(path) {
    if (!path) return;
    const element = findRowElement(path);
    if (element && fileTreeContainer?.contains(element)) {
      element.focus({ preventScroll: true });
    }
  }

  // Focus return after a rename. The rename input unmounts when renaming ends
  // (Enter, Esc or a blur), which would otherwise leave focus on the page and
  // force the user to press the switch-panel key before the tree worked again.
  // The row that gets focus back is the keyboard cursor, not the selection:
  // F2 renames the row under the cursor, which may be a different file than the
  // one loaded in the player and editor.
  let wasRenaming = false;
  /** Path under the cursor when the rename started. */
  let renameReturnRow = /** @type {string | null} */ (null);
  $effect(() => {
    const renaming = $renamingPath !== null;
    if (renaming) {
      wasRenaming = true;
      renameReturnRow = activeRowPath ?? null;
      return;
    }
    if (!wasRenaming) return;
    wasRenaming = false;

    // A rename started from the right panel gives the keyboard back to it.
    if (rightPanel?.contains(document.activeElement)) return;

    // Otherwise focus goes back to the row the rename started on. Its path may
    // have changed: `handleRename` remaps the selection only, so the cursor is
    // matched by name in its folder when the old path is gone. The row may also
    // only exist once the folder refreshed, which the tick below waits for.
    const rowPath = renameReturnRow ?? activeRowPath;
    renameReturnRow = null;
    if (!rowPath) return;
    treeFocusMode.set("navigation");
    setTreeKeyboardActive(true);
    void tick().then(() => {
      const target = remapRenamedRow(rowPath);
      if (!target) return;
      cursorIsKeyboard = true;
      setActiveRow(target);
      scheduleRowScroll(target);
      focusTreeRow(target);
    });
  });

  /**
   * The row to focus after a rename: the same path when it still exists, or the
   * row in its folder whose name matches the renamed one. Returns `null` when
   * neither is visible (the folder did not reload).
   * @param {string} oldPath
   * @returns {string | null}
   */
  function remapRenamedRow(oldPath) {
    if (visibleRows.some((row) => row.path === oldPath)) return oldPath;
    // A rename keeps the item in its folder, so the row after it in the list is
    // the renamed item. Match by name from the selection when it was remapped.
    const renamed =
      selectedFile && parentPath(selectedFile) === parentPath(oldPath)
        ? selectedFile
        : selectedFolder && parentPath(selectedFolder) === parentPath(oldPath)
          ? selectedFolder
          : null;
    return renamed && visibleRows.some((row) => row.path === renamed)
      ? renamed
      : null;
  }

  /**
   * Focus follows the cursor while the keyboard is in the tree. Without this a
   * row would render focused but the cursor moved on, and the next arrow key
   * would start again from the old row.
   */
  $effect(() => {
    const path = cursorRowPath;
    if (!treeIsKeyboardActive || !path) return;
    focusTreeRow(path);
  });

  /**
   * Focus moving out of the tree (Tab, a click in the editor, a modal) turns
   * the tree keys off so they cannot fight with the editor or a dialog.
   * @param {FocusEvent} event
   */
  function handleFocusChange(event) {
    if (isTypingTarget(event.target)) return;
    if (!(event.target instanceof Element)) return;
    if (event.target.closest(".file-tree-panel")) {
      setTreeKeyboardActive(true);
    } else if (treeIsKeyboardActive) {
      setTreeKeyboardActive(false);
    }
  }

  /**
   * Keys pressed on the panel itself (Tab focus, or a click below the rows).
   * Rows route through the same handler with their own path.
   * @param {string} path
   * @param {KeyboardEvent} e
   */
  function keydownFromTree(path, e) {
    if (!path) return;
    handleTreeNavigation(path, e);
  }

  /**
   * Turns the tree keys on when the tree itself is clicked, including empty
   * space below the rows.
   */
  function handleTreePanelPointerDown() {
    // Any press in the tree means the keyboard now belongs to it (the focus
    // ring shows on the panel); the next key resumes from the clicked row.
    setTreeKeyboardActive(true);
  }

  // ========== CLEANUP ==========
  $effect(() => {
    window.addEventListener("keydown", handleShortcutKeyDown);
    window.addEventListener("keydown", handleSwitchPanel);
    // Navigation runs in the capture phase so a focused row cannot swallow it.
    /** @param {Event} event */
    const onWindowKeyDown = (event) => {
      handleTreeNavigation("", /** @type {KeyboardEvent} */ (event));
    };
    window.addEventListener("keydown", onWindowKeyDown, true);
    window.addEventListener("focusin", handleFocusChange, true);
    return () => {
      document.body.classList.remove("resizing");
      document.removeEventListener("mousemove", handleResize);
      document.removeEventListener("mouseup", stopResize);

      if (audioFile?.url?.startsWith("blob:")) {
        URL.revokeObjectURL(audioFile.url);
      }

      window.removeEventListener("keydown", handleShortcutKeyDown);
      window.removeEventListener("keydown", handleSwitchPanel);
      window.removeEventListener("keydown", onWindowKeyDown, true);
      window.removeEventListener("focusin", handleFocusChange, true);

      // Clean up hover timer
      if (hoverTimer) {
        clearTimeout(hoverTimer);
      }
      clearTypeAhead();
      if (rowScrollTimer) {
        clearTimeout(rowScrollTimer);
        rowScrollTimer = null;
      }
    };
  });

  // ========== RENAME & DELETE HANDLERS ==========
  /**
   * @param {string} oldPath
   * @param {string} newName
   */
  async function handleRename(oldPath, newName) {
    try {
      const api_url = "/api/rename"; // build
      const res = await fetch(api_url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ oldPath, newName }),
      });
      if (!res.ok) {
        throw new Error(await readApiError(res));
      }
      const data = await res.json();

      // Update expanded directories if the renamed item was expanded
      if (expandedDirs.has(oldPath)) {
        expandedDirs.delete(oldPath);
        expandedDirs.add(data.newPath);
      }

      // Update selected item if it was renamed
      if (selectedFolder === oldPath) selectedFolder = data.newPath;
      if (selectedFile === oldPath) selectedFile = data.newPath;

      // The cache is keyed by path, and the vacated name can be reused by a
      // folder created later. Forget both ends of the rename before the
      // parent reload, which would otherwise attach the old children to the
      // new entry.
      invalidateDirectory(oldPath);
      invalidateDirectory(data.newPath);

      // Only the two folders involved changed; reloading the whole library
      // would throw away every other expansion.
      await refreshFolders(parentPath(oldPath), parentPath(data.newPath));
      toast.success("Renamed successfully");
    } catch (e) {
      toast.error(
        `Rename failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /**
   * @param {string} path
   */
  async function handleDelete(path) {
    try {
      const api_url = "/api/delete"; // build
      const res = await fetch(api_url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path }),
      });
      if (!res.ok) {
        throw new Error(await readApiError(res));
      }

      // Clear selection if the deleted item was selected
      if (selectedFolder === path) selectedFolder = null;
      if (selectedFile === path) selectedFile = null;

      // Remove from expanded set if it was a directory
      if (expandedDirs.has(path)) {
        expandedDirs.delete(path);
      }

      // A folder created later under the same name must not inherit the
      // deleted folder's cached children.
      invalidateDirectory(path);

      await refreshFolders(parentPath(path));
      toast.success("Deleted successfully");
    } catch (e) {
      toast.error(
        `Delete failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /**
   * @param {string} sourcePath
   * @param {string} destFolderPath
   */
  async function handleMove(sourcePath, destFolderPath) {
    try {
      const api_url = "/api/move"; // build
      const res = await fetch(api_url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: sourcePath,
          destination: destFolderPath,
        }),
      });
      if (!res.ok) {
        throw new Error(await readApiError(res));
      }
      toast.success("Moved successfully");
      // The item now lives in the destination, so follow it there: the cursor
      // and the selection would otherwise keep pointing at a path that is gone
      // (F2/Delete then had nothing to act on, or aimed at the old row).
      const movedName = sourcePath.split("/").pop() ?? sourcePath;
      const movedPath = childPath(destFolderPath, movedName);
      // The destination is opened so the moved row is on screen; a collapsed
      // folder would otherwise hide the row the keyboard just followed.
      expandedDirs.add(destFolderPath);
      const followCursor = activeRowPath === sourcePath;
      if (followCursor) setActiveRow(movedPath);
      if (selectedFile === sourcePath) selectedFile = movedPath;
      if (selectedFolder === sourcePath) selectedFolder = movedPath;
      // The item left the source path and may have taken a name that was
      // cached for an older item at the destination.
      invalidateDirectory(sourcePath);
      invalidateDirectory(movedPath);
      // Reload the source and the destination folders.
      await refreshFolders(parentPath(sourcePath), destFolderPath);
      if (followCursor) {
        // The destination row only exists once its folder has loaded.
        await tick();
        scheduleRowScroll(movedPath);
      }
    } catch (e) {
      toast.error(`Move failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /**
   * @param {string} parentPath
   * @param {string} [baseName]
   */
  async function handleCreateFolder(parentPath, baseName = "New Folder") {
    try {
      const desiredPath = parentPath ? `${parentPath}/${baseName}` : baseName;
      const api_url = "/api/mkdir"; // build

      const res = await fetch(api_url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: desiredPath }),
      });

      if (!res.ok) {
        throw new Error(await readApiError(res));
      }

      const data = await res.json();

      // If creating inside a folder, make sure that parent is expanded
      if (parentPath) {
        expandedDirs.add(parentPath);
      }

      // Select the newly created folder
      selectedFolder = data.path; // or desiredPath if API doesn't return path
      selectedFile = null;

      toast.success(`Folder created: ${data.path}`);
      // The parent is expanded above, so make sure its children are loaded.
      await loadDirectory(parentPath, { force: true });
      // Move the keyboard cursor onto the new folder. It is selected above, and
      // F2/Delete read the cursor in preference to the selection: leaving it on
      // a previously focused row made the next F2 rename that row instead. The
      // dashed outline stays visible so it is clear which row F2 would rename.
      await tick();
      cursorIsKeyboard = true;
      setActiveRow(data.path);
    } catch (e) {
      toast.error(
        `Create folder failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /**
   * @param {string} path
   */
  async function handleCopyItem(path) {
    try {
      const api_url = "/api/copy"; // build
      const res = await fetch(api_url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path }),
      });
      if (!res.ok) {
        throw new Error(await readApiError(res));
      }

      // The original stays where it is, so keep it where the keyboard expects
      // it. Clearing the selection (as delete does) left F2/Delete with no
      // target after a copy, so the shortcuts did nothing until another click.
      const copiedIsFolder = visibleRows.some(
        (row) => row.path === path && row.type === "directory",
      );
      if (copiedIsFolder) {
        selectFolder(path);
      } else {
        selectFile(path);
      }
      setActiveRow(path);
      await tick();
      await refreshFolders(parentPath(path));
      toast.success("Copied successfully");
    } catch (e) {
      toast.error(`Copy failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // Only one scroll retry chain may be pending: a new selection or tree update
  // replaces the previous one, and unmounting clears it so no timer can fire
  // after the component (or the test DOM) is gone.
  /** @type {ReturnType<typeof setTimeout> | null} */
  let scrollTimer = null;

  function clearScrollTimer() {
    if (scrollTimer) {
      clearTimeout(scrollTimer);
      scrollTimer = null;
    }
  }

  // Function to scroll selected item into view
  function scrollSelectedIntoView() {
    if (!selectedFile && !selectedFolder) return;

    const selectedPath = selectedFile || selectedFolder;

    // Use a combination of techniques
    const tryScroll = (attempt = 0) => {
      if (attempt > 5) return; // Max 5 attempts

      const selector = selectedFile
        ? `[data-file-path="${selectedPath}"]`
        : `[data-folder-path="${selectedPath}"]`;

      const element = document.querySelector(selector);

      if (element && fileTreeContainer) {
        // Force scroll regardless of position
        element.scrollIntoView({
          block: "center",
          inline: "nearest",
        });
      } else {
        // Element not found yet, try again
        scrollTimer = setTimeout(
          () => {
            scrollTimer = null;
            tryScroll(attempt + 1);
          },
          50 * (attempt + 1),
        );
      }
    };

    // Start trying. A chain started for an older selection is obsolete.
    clearScrollTimer();
    scrollTimer = setTimeout(() => {
      scrollTimer = null;
      tryScroll();
    }, 50);
  }

  // Watch for sort config changes
  $effect(() => {
    if ($sortConfig) {
      // When sort changes, scroll selected item into view
      scrollSelectedIntoView();
    }
  });

  // Also watch for selection changes
  $effect(() => {
    if (selectedFile || selectedFolder) {
      scrollSelectedIntoView();
    } else {
      // Drop a retry chain for a selection that no longer exists.
      clearScrollTimer();
    }
  });

  // Watch for tree data changes (after refresh, upload, etc.)
  $effect(() => {
    if (treeData.length > 0) {
      scrollSelectedIntoView();
    }
  });

  // ========== SEARCH FUNCTION ==========
  /**
   * Keep only the folders leading to a search hit.
   *
   * A folder is kept when it is a hit itself or contains one, so the matches
   * render in their normal place in the tree with their ancestor folders.
   * `folderIndex` is the reactive `childrenByPath` map: reading it keeps the
   * filtered view in sync as the search loads the folders above each hit.
   * @param {TreeItem[]} nodes
   * @param {Set<string>} hitPaths
   * @param {Map<string, TreeItem[]>} folderIndex
   * @returns {TreeItem[]}
   */
  function filterTreeToHits(nodes, hitPaths, folderIndex) {
    if (hitPaths.size === 0) return [];

    /**
     * @param {TreeItem} node
     * @returns {TreeItem | null}
     */
    function filterNode(node) {
      if (node.type !== "directory") {
        return hitPaths.has(node.path) ? node : null;
      }

      const cached = folderIndex.get(node.path) ?? getChildren(node.path);
      const children = cached.length ? cached : (node.children ?? []);
      const kept = children.map(filterNode).filter((child) => child !== null);

      if (hitPaths.has(node.path) || kept.length > 0) {
        return { ...node, children: kept.length > 0 ? kept : children };
      }
      return null;
    }

    return nodes.map(filterNode).filter((node) => node !== null);
  }

  // Logout handler
  function handleLogout() {
    logout();
  }

  async function checkVersion() {
    try {
      const data = await fetchVersionInfo();
      currentVersion = data.current_version;
      gitSha = data.git_sha || null;
      if (data.update_available) {
        toast.show(
          "Update available, check GitHub for more info",
          "info",
          10000,
        );
      }
    } catch (e) {
      console.warn("Version check failed:", e);
    }
  }

  /**
   * @param {DragEvent} e
   */
  function handleDocumentDragStart(e) {
    // Native drags are only external files or dragged text now; tree moves
    // are pointer-driven (see handleTreePointerDown), so no tree item needs
    // to be recognised here.
    const el = e.target instanceof HTMLElement ? e.target : null;
    isTextDrag = !!(
      el &&
      (el.tagName === "INPUT" ||
        el.tagName === "TEXTAREA" ||
        el.isContentEditable ||
        (el.closest && el.closest('input, textarea, [contenteditable="true"]')))
    );
  }

  function handleDocumentDragEnd() {
    isTextDrag = false;
    // An internal drag can be released anywhere; never leave the overlay on.
    endDrag();
  }

  onMount(() => {
    initAuth();

    // Add auth headers to all fetch requests
    const originalFetch = window.fetch.bind(window);
    window.fetch = async (url, options = {}) => {
      const headers = getAuthHeaders();
      options.headers = {
        ...headers,
        ...options.headers,
      };

      const writePath = metadataWritePath(url, options);
      const pausedStreaming = writePath
        ? pauseStreamingForMetadataWrite(writePath)
        : false;

      try {
        const response = await originalFetch(url, options);

        // If unauthorized, logout
        if (response.status === 401) {
          logout();
        }

        return response;
      } finally {
        if (pausedStreaming) resumeStreamingAfterMetadataWrite();
      }
    };

    window.addEventListener("refreshFileTree", loadFileTree);
    window.addEventListener("stream-playback-error", handleStreamPlaybackError);
    scrollSelectedIntoView();

    checkVersion();
    loadUploadLimit();

    // There is no resume yet, so warn before a reload drops the queue.
    /** @param {BeforeUnloadEvent} event */
    const handleBeforeUnload = (event) => {
      if (!isUploading) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);

    document.addEventListener("dragstart", handleDocumentDragStart);
    document.addEventListener("dragend", handleDocumentDragEnd);

    // Drag state is also reset from capture-phase window listeners: a child
    // handler that calls stopPropagation() (or throws) can no longer keep the
    // overlay on. Capture also runs before the container's own drop handler,
    // so the overlay is already gone while the upload is being set up.
    /** @param {DragEvent} event */
    const handleWindowDragOverCapture = (event) => {
      if (hasFiles(event)) event.preventDefault();
    };
    /** @param {DragEvent} event */
    const handleWindowDropCapture = (event) => {
      if (hasFiles(event)) event.preventDefault();
      endDrag();
    };
    const handleWindowDragEnd = () => endDrag();
    const handleWindowBlur = () => resetDragState();
    /** @param {KeyboardEvent} event */
    const handleWindowKeyDown = (event) => {
      // Esc cancels a native drag; Firefox may not send dragleave for it.
      if (event.key === "Escape" && (isDragging || isInternalDrag)) endDrag();
    };
    /** @param {PointerEvent} event */
    const handleWindowPointer = (event) => {
      // Only the external-file overlay needs this fallback. A tree drag ends
      // through its own pointerup/cancel handlers, so a stray pointer event
      // must not clear it.
      if (!isDragging) return;
      // A pointerdown means the previous drag session is definitely over.
      // While a native drag is running the browser suppresses mouse/pointer
      // events, so one arriving with no button held is also terminal.
      if (event.type === "pointerdown" || event.buttons === 0) endDrag();
    };
    const handleVisibilityChange = () => {
      if (document.hidden) resetDragState();
    };

    window.addEventListener("dragover", handleWindowDragOverCapture, true);
    window.addEventListener("drop", handleWindowDropCapture, true);
    window.addEventListener("dragend", handleWindowDragEnd, true);
    // Non-passive: while an internal drag is active this takes over the wheel
    // so the tree scrolls even if Firefox targets the event outside the panel.
    window.addEventListener("wheel", handleTreeWheel, {
      capture: true,
      passive: false,
    });
    window.addEventListener("blur", handleWindowBlur);
    window.addEventListener("keydown", handleWindowKeyDown, true);
    window.addEventListener("pointerdown", handleWindowPointer, true);
    window.addEventListener("pointerup", handleWindowPointer, true);
    window.addEventListener("pointermove", handleWindowPointer, true);
    // Internal moves are pointer-driven; these listeners follow the press,
    // the threshold, the hovered drop target and the release.
    window.addEventListener("pointermove", handleTreePointerMove, true);
    window.addEventListener("pointerup", handleTreePointerUp, true);
    window.addEventListener("pointercancel", handleTreePointerCancel, true);
    /** @param {MouseEvent} event */
    const handleDragClick = (event) => {
      if (!suppressTreeClick) return;
      suppressTreeClick = false;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("click", handleDragClick, true);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      clearScrollTimer();
      if (streamResumeTimer !== null) {
        clearTimeout(streamResumeTimer);
        streamResumeTimer = null;
      }
      resetDragState();
      window.fetch = originalFetch; // Restore original fetch
      window.removeEventListener("refreshFileTree", loadFileTree);
      window.removeEventListener(
        "stream-playback-error",
        handleStreamPlaybackError,
      );
      window.removeEventListener("beforeunload", handleBeforeUnload);
      document.removeEventListener("dragstart", handleDocumentDragStart);
      document.removeEventListener("dragend", handleDocumentDragEnd);
      window.removeEventListener("dragover", handleWindowDragOverCapture, true);
      window.removeEventListener("drop", handleWindowDropCapture, true);
      window.removeEventListener("dragend", handleWindowDragEnd, true);
      window.removeEventListener("wheel", handleTreeWheel, true);
      window.removeEventListener("blur", handleWindowBlur);
      window.removeEventListener("keydown", handleWindowKeyDown, true);
      window.removeEventListener("pointerdown", handleWindowPointer, true);
      window.removeEventListener("pointerup", handleWindowPointer, true);
      window.removeEventListener("pointermove", handleWindowPointer, true);
      window.removeEventListener("pointermove", handleTreePointerMove, true);
      window.removeEventListener("pointerup", handleTreePointerUp, true);
      window.removeEventListener(
        "pointercancel",
        handleTreePointerCancel,
        true,
      );
      window.removeEventListener("click", handleDragClick, true);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      resetDragState();
    };
  });

  $effect(() => {
    if (!$isAuthenticated) {
      // Reset so the next login loads a fresh tree, and drop cached folders so
      // another account never sees them.
      treeRequested = false;
      resetTree();
      return;
    }
    if (treeRequested) return;
    treeRequested = true;
    loadFileTree();
  });

  // Event handler for opening logs
  function handleOpenLogs() {
    showLogViewer = true;
  }

  $effect(() => {
    // Setup event listener
    window.addEventListener("openLogs", handleOpenLogs);

    return () => {
      window.removeEventListener("openLogs", handleOpenLogs);
    };
  });

  $effect(() => {
    if (!$settings.enablePlayer && audioFile) {
      // Player was disabled - clean up audio
      if (audioFile?.url?.startsWith("blob:")) {
        URL.revokeObjectURL(audioFile.url);
      }
      audioFile = null;

      // If you want to also stop any playing audio through the player component
      if (playerComponent?.stop) {
        playerComponent.stop();
      }
    }
  });

  $effect(() => {
    // When selected file changes OR player enabled setting changes
    if ($settings.enablePlayer && selectedFile) {
      // Check if it's an audio file
      const isAudio = selectedFile.match(
        /\.(mp3|flac|wav|aif|aiff|aac|ogg|m4a|wma|opus|ape|dsf|dff)$/i,
      );

      if (isAudio) {
        // Reload on a different file, or when the streaming setting changed
        // the way this file is loaded. Toggling the setting keeps the position.
        const mode = $settings.rangeStreaming ? "stream" : "blob";
        const sameFile = audioFile?.originalName === selectedFile;
        if (!audioFile || !sameFile || audioFile.mode !== mode) {
          const resume = sameFile
            ? playerComponent?.capturePlaybackState?.()
            : null;
          loadAudioFile(
            selectedFile,
            resume ? { startTime: resume.time, autoplay: resume.playing } : {},
          );
        }
      } else if (audioFile) {
        // Selected file is not audio but we have an audio file loaded - clear it
        if (audioFile?.url?.startsWith("blob:")) {
          URL.revokeObjectURL(audioFile.url);
        }
        audioFile = null;
      }
    } else if (!$settings.enablePlayer && audioFile) {
      // Player was disabled - clean up audio
      if (audioFile?.url?.startsWith("blob:")) {
        URL.revokeObjectURL(audioFile.url);
      }
      audioFile = null;
    }
  });
</script>

{#if !$isAuthenticated}
  <Login />
{:else}
  <div
    role="region"
    class="container"
    bind:this={appContainer}
    ondragenter={handleDragEnter}
    ondragover={handleDragOver}
    ondragleave={handleDragLeave}
    ondrop={handleDrop}
    onpointerdown={handleTreePointerDown}
    class:dragging={isDragging}
  >
    <!-- Theme switch, help toggle and settings toggle -->
    <div class="theme-toggle-group">
      <button
        class="settings-toggle"
        class:blurred={isDragging}
        onclick={() => (showSettingsModal = true)}
        title="Settings"
      >
        <span>Settings</span>
      </button>
      <button
        class="help-toggle"
        class:blurred={isDragging}
        onclick={() => (showHelpModal = true)}
        title="Help & Information"
      >
        <span>Help</span>
      </button>
      <button
        class="theme-toggle"
        class:blurred={isDragging}
        onclick={toggleTheme}
      >
        {#if $theme === "light"}
          <span>Light</span>
        {:else}
          <span>Dark</span>
        {/if}
      </button>
    </div>

    <!-- Byte progress bar for uploads -->
    {#if showProgressBar}
      <div
        class="upload-progress-bar"
        class:indeterminate={$upload.phase === "preparing" ||
          $upload.phase === "refreshing" ||
          $upload.totalBytes === 0}
        style="width: {uploadPercent}%;"
      ></div>
    {/if}

    <!-- Toast notifications -->
    <ToastContainer />
    <UploadTray />

    <!-- Main split layout -->
    <div class="split-container" class:blurred={isDragging}>
      <!-- Left Panel - Folder Navigation / File Selection -->
      <div class="panel left-panel" style="width: {leftPanelWidth}%;">
        <div class="panel-header">
          <h3>File Browser</h3>
          <div class="header-actions">
            <!-- User info and logout -->
            <button class="logout-btn" onclick={handleLogout} title="Logout">
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                <polyline points="16 17 21 12 16 7" />
                <line x1="21" y1="12" x2="9" y2="12" />
              </svg>
              Logout
            </button>
            {#if isLoading}
              <div class="status loading-spinner">
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                >
                  <circle
                    cx="12"
                    cy="12"
                    r="10"
                    stroke-dasharray="32"
                    stroke-dashoffset="32"
                  >
                    <animate
                      attributeName="stroke-dashoffset"
                      values="32;0"
                      dur="1s"
                      repeatCount="indefinite"
                    />
                  </circle>
                </svg>
                Loading...
              </div>
            {/if}

            <!-- Create folder in root button -->
            <button
              class="create-folder-btn"
              onclick={() => handleCreateFolder("")}
              title="Create folder in root"
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <path
                  d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"
                />
                <line x1="12" y1="11" x2="12" y2="17" />
                <line x1="9" y1="14" x2="15" y2="14" />
              </svg>
              <span>New Folder</span>
            </button>

            <!-- Upload folder button -->
            <button
              class="create-folder-btn"
              onclick={() => folderInput?.click()}
              title="Upload a folder from this computer"
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="17 8 12 3 7 8" />
                <line x1="12" y1="3" x2="12" y2="15" />
              </svg>
              <span>Upload</span>
            </button>
            <input
              bind:this={folderInput}
              type="file"
              webkitdirectory
              multiple
              class="hidden-file-input"
              onchange={handleFolderInput}
            />

            <!-- Search input -->
            <div class="search-container">
              <input
                type="text"
                class="search-input"
                placeholder="Search files..."
                bind:value={searchQuery}
                onkeydown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    submitSearch();
                  } else if (e.key === "Escape") {
                    searchQuery = "";
                  }
                }}
              />
              {#if searchQuery}
                <button
                  class="search-clear"
                  onclick={() => (searchQuery = "")}
                  title="Clear search"
                >
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                  >
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              {/if}
            </div>
            <SortButton />
            <button
              class="refresh-btn"
              onclick={loadFileTree}
              title="Refresh file tree"
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <path d="M23 4v6h-6M1 20v-6h6" />
                <path
                  d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"
                />
              </svg>
            </button>
          </div>
        </div>

        <div
          class="panel-content file-tree-panel"
          class:tree-keyboard-active={treeIsKeyboardActive}
          bind:this={fileTreeContainer}
        >
          {#if isLoading && treeData.length === 0}
            <div class="empty-state">
              <svg
                width="48"
                height="48"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.5"
              >
                <circle cx="12" cy="12" r="10" />
                <path d="M12 6v6l4 2" />
              </svg>
              <p>Loading files...</p>
            </div>
          {:else if error}
            <div class="error-state">
              <svg
                width="48"
                height="48"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.5"
              >
                <circle cx="12" cy="12" r="10" />
                <line x1="12" y1="8" x2="12" y2="12" />
                <circle cx="12" cy="16" r="0.5" fill="currentColor" />
              </svg>
              <p>Failed to load files</p>
              <p class="error-details">{error}</p>
              <button class="retry-btn" onclick={loadFileTree}>Retry</button>
            </div>
          {:else}
            <div class="file-tree-container">
              {#if sortedTreeData.length === 0}
                <div class="empty-state">
                  <svg
                    width="48"
                    height="48"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.5"
                  >
                    <path
                      d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"
                    />
                  </svg>
                  {#if isSearching}
                    <p>
                      {#if $searchResults.loading}
                        Searching…
                      {:else}
                        No matches for "{submittedQuery.trim()}"
                      {/if}
                    </p>
                  {:else}
                    <p>No music files found</p>
                  {/if}
                </div>
              {:else}
                <!-- The tree is the panel's only focus stop: it owns the
                     cursor, so `aria-activedescendant` and the roving row
                     tabindex point a screen reader at the same row. -->
                <ul
                  class="file-tree"
                  role="tree"
                  aria-label={isSearching ? "Search results" : "Music library"}
                  aria-activedescendant={activeRowId ?? undefined}
                  tabindex={treeHasRowTabStop ? -1 : 0}
                  onpointerdown={handleTreePanelPointerDown}
                  onkeydown={(event) =>
                    keydownFromTree(
                      activeRowPath ??
                        rovingRowPath ??
                        visibleRows[0]?.path ??
                        null,
                      event,
                    )}
                >
                  {#each sortedTreeData as item, index (item.path)}
                    <TreeNode
                      {item}
                      rowIdPrefix={isSearching ? "search-" : ""}
                      onRowId={registerRowId}
                      onTabStop={registerTabStop}
                      rowCount={sortedTreeData.length}
                      rowPosition={index + 1}
                      cursorPath={cursorRowPath}
                      rovingPath={rovingRowPath}
                      onRowKeys={handleTreeNavigation}
                      onCursor={handleRowClicked}
                      onOpenInEditor={activateRowInEditor}
                      expanded={expandedForDisplay}
                      {toggleDir}
                      {selectFile}
                      {selectFolder}
                      {selectedFolder}
                      {selectedFile}
                      onRename={handleRename}
                      onDelete={handleDelete}
                      onCreateFolder={handleCreateFolder}
                      onCopy={handleCopyItem}
                      onLoad={loadDirectory}
                    />
                  {/each}
                </ul>
              {/if}
            </div>
          {/if}
        </div>
      </div>

      <!-- Resizer handle -->
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <div
        role="separator"
        class="resizer {isResizing ? 'resizing' : ''}"
        onmousedown={startResize}
      ></div>

      <!-- Right Panel - Metadata Editing -->
      <div
        class="panel right-panel"
        bind:this={rightPanel}
        style="width: {100 - leftPanelWidth}%;"
      >
        <div class="panel-header">
          <h3>
            {#if selectedFile && selectedFile.match(/\.(jpg|jpeg|png|gif|bmp|webp)$/i)}
              Image Viewer
            {:else if selectedFile && selectedFile.match(/\.(txt|lrc)$/i)}
              Text Editor
            {:else if selectedFile && !isAudioFile(selectedFile)}
              File Info (read-only)
            {:else if selectedFile}
              Metadata Editor
            {:else if selectedFolder && !selectedFile}
              Folder Overview
            {:else}
              File Viewer
            {/if}
          </h3>
          {#if selectedFolder && !selectedFile}
            <button
              class="toggle-overview-btn"
              class:active={showFolderOverview}
              onclick={() => (showFolderOverview = !showFolderOverview)}
              title="Toggle folder metadata overview"
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <rect x="3" y="3" width="7" height="7" rx="1" />
                <rect x="14" y="3" width="7" height="7" rx="1" />
                <rect x="3" y="14" width="7" height="7" rx="1" />
                <rect x="14" y="14" width="7" height="7" rx="1" />
              </svg>
            </button>
          {/if}
        </div>

        <div class="panel-content">
          {#if selectedFile && selectedFile.match(/\.(jpg|jpeg|png|gif|bmp|webp)$/i)}
            <ImageViewer filePath={selectedFile} />
          {:else if selectedFile && selectedFile.match(/\.(txt|lrc)$/i)}
            <TextEditor filePath={selectedFile} />
          {:else if selectedFile}
            <MetadataEditor filePath={selectedFile} />
          {:else if selectedFolder && showFolderOverview}
            <FolderOverview
              folderPath={selectedFolder}
              audioFiles={audioFilesInFolder}
              folderLoading={directOverviewLoading}
            />
          {:else}
            <div class="empty-state">
              <svg
                width="48"
                height="48"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.5"
              >
                <path
                  d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"
                />
                <polyline points="14 2 14 8 20 8" />
                <line x1="16" y1="13" x2="8" y2="13" />
                <line x1="16" y1="17" x2="8" y2="17" />
                <polyline points="10 9 9 9 8 9" />
              </svg>
              <p>Select a file to view or edit</p>
            </div>
          {/if}
        </div>
      </div>
    </div>
  </div>

  <!-- Player component -->
  <!-- The lyrics editor keeps the player interactive. -->
  <div
    class="player-wrapper"
    class:blurred={isDragging}
    data-dialog-companion="true"
  >
    <Player {audioFile} bind:this={playerComponent} />
  </div>
  <HelpModal
    isOpen={showHelpModal}
    onClose={() => (showHelpModal = false)}
    {currentVersion}
    {gitSha}
  />
  <LogViewer isOpen={showLogViewer} onClose={() => (showLogViewer = false)} />
  <SettingsModal
    isOpen={showSettingsModal}
    onClose={() => (showSettingsModal = false)}
  />
{/if}

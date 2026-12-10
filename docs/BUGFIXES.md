# Fixed bugs

Historical record of confirmed defects and the fixes that resolved them. All
items below are fixed and covered by a regression test; the test names are
listed in [Regression tests](#regression-tests).

Line references in B-01 to B-30 point at the tree _before_ the Phase 3
refactor. The code now lives in `backend/routes/` and the support modules
(`paths.py`, `errors.py`, `auth.py`, `library.py`, `renaming.py`); new entries
should reference the current files. See [ARCHITECTURE.md](ARCHITECTURE.md) for
the current layout.

Severity legend: **P0** data loss / library escape, **P1** crash or wrong
status code, **P2** correctness or polish.

## Library root and path containment

- [x] **B-01 (P0) `DELETE /api/delete` can delete the whole library.**
      `delete_item()` (`app.py:1204`) accepts `path: "/"`, `"."` or `"./"`;
      `safe_path()` resolves them to `MUSIC_ROOT` and `shutil.rmtree()` removes it.
      **Fix:** refuse to delete the library root itself (`realpath(full_path) ==
realpath(MUSIC_ROOT)`) with `400`.
      **Test:** delete `"."` and `"/"` -> 400, `MUSIC_ROOT` still exists.

- [x] **B-02 (P0) `POST /api/mkdir` can create a folder outside the library.**
      `create_directory()` (`app.py:1129-1143`) validates `path`, then
      `_unique_path()` turns `MUSIC_ROOT` into `<parent>/music (1)` and creates it.
      **Fix:** reject a resolved path equal to `MUSIC_ROOT`, and re-check
      `_is_within(MUSIC_ROOT, full_path)` after every `_unique_path()` result.
      **Test:** `path: "/"` and `"."` with default and `merge` conflict -> 400; no
      sibling folder appears.

- [x] **B-03 (P0) `POST /api/copy` copies the library to its parent.**
      `copy_item()` (`app.py:1318-1330`) builds `MUSIC_ROOT + " - Copy"` without a
      containment check, so copying `"/"` writes outside the library.
      **Fix:** reject the root item; re-check the generated destination with
      `_is_within()` before `shutil.copytree()` / `copy2()`.
      **Test:** copy `"/"` and `"."` -> 400 and no `music - Copy` sibling.

- [x] **B-04 (P1) An empty `MUSIC_FOLDER` disables path containment.**
      `app.py:148` accepts `MUSIC_FOLDER=""`; `safe_path()` (`app.py:821`) then
      returns the raw user path (`if not MUSIC_FOLDER: return file_path`), so
      `/etc/passwd` and absolute upload targets are accepted.
      **Fix:** `MUSIC_FOLDER = os.getenv('MUSIC_FOLDER') or '/music'`, and remove
      the bypass branch from `safe_path()` (a resolved root always exists).
      **Test:** subprocess import with `MUSIC_FOLDER=""`; `safe_path("/etc/passwd")`
      raises `AccessDenied`.

- [x] **B-05 (P1) `POST /api/rename` silently overwrites an existing file.**
      On Linux `os.rename()` replaces the destination. Renaming `a.mp3` to an
      existing `b.mp3` (`app.py:1184-1188`) destroys `b.mp3` with no error.
      **Fix:** if the destination exists and is not the same file, return `409`
      (use `os.path.samefile()` for case-only renames when available).
      **Test:** rename onto an existing file -> 409, both files unchanged; rename
      to the same name -> 200.

- [x] **B-06 (P1) `POST /api/move` uses `startswith` for self-containment.**
      `app.py:1267-1269` checks `new_full.startswith(source_full + os.sep)`; the
      same folder reached through a symlink component bypasses the check and can
      be moved into its own subtree.
      **Fix:** `_is_within(source_full, new_full)` (or `dest_full`) with realpath.
      **Test:** move `album` into `album/sub` -> 400; do the same through an
      inside-pointing symlink alias -> 400.

- [x] **B-07 (P1) Concurrent uploads can overwrite each other.**
      `_unique_path()` (`app.py:176`) checked then returned a name; two threads
      uploading the same name could both pick `song (1).mp3` and the second
      `os.replace()` (`app.py:1057`) clobbered the first. Uploads now write the
      temp file first and claim the destination with an atomic `os.link()` that
      fails on `EEXIST`, then retry the next free name. The same check-then-act
      pattern still exists in `copy_item()` and in the duplicate-name loops of
      smart rename; those only copy or rename the same source, so they are
      accepted rather than treated as data loss (see
      [SECURITY.md](../SECURITY.md#accepted-risks--non-goals)).
      **Test:** simulated race between the existence check and the claim; both
      files survive under different names, and an identical concurrent upload is
      skipped.

## Requests, config, errors

- [x] **B-08 (P1) JSON body handling returns HTML or 500.**
      Twelve routes call `request.get_json()` without `silent=True` or a dict
      check (`app.py:895, 927, 1162, 1206, 1239, 1294, 1509, 1585, 1632, 1706,
1862, 2297`; `1390` already uses `or {}`). Consequences: no/wrong
      `Content-Type` -> Flask HTML 415; malformed JSON -> HTML 400; a JSON list or
      string -> `AttributeError` -> 500.
      **Fix:** one helper, e.g. `_json_object()` returning `(data, error_response)`,
      used by every JSON route; add JSON handlers for `400` and `415`.
      **Test:** for each route: no body, `text/plain` body, malformed JSON, `[]` and
      `"x"` -> JSON error with 400/415, never HTML and never 500.

- [x] **B-09 (P1) Invalid integer env vars crash the app at import.**
      `TOKEN_EXPIRE_HOURS` (`app.py:100`) and `CACHE_TTL_SECONDS` (`app.py:399`)
      use bare `int(os.getenv(...))`. `TOKEN_EXPIRE_HOURS=abc` or
      `CACHE_TTL_SECONDS=soon` raises `ValueError` before Flask starts.
      **Fix:** reuse the `_env_size_mib` pattern with a generic `_env_int(name,
default, minimum)` that warns and falls back.
      **Test:** subprocess imports with invalid/zero/negative values and succeeds.

- [x] **B-10 (P1) `natural_key()` crashes on some Unicode digits.**
      `part.isdigit()` is true for `²` but `int("²")` raises `ValueError`, so a file
      named `track².mp3` makes `/api/files` return 500 (`app.py:679`).
      **Fix:** `part.isascii() and part.isdigit()`, or a `try/except ValueError`.
      **Test:** library containing `a².mp3` and `a10.mp3` lists in natural order.

- [x] **B-11 (P1) `build_tree()` returns 500 when an entry disappears mid-walk.**
      Only `PermissionError` is caught (`app.py:683-771`); a concurrent delete/rename
      between `listdir()` and `os.stat()` raises `FileNotFoundError`.
      **Fix:** wrap each entry's stat/classification in `try/except OSError:
continue` (and keep the directory-level `PermissionError` handling).
      **Test:** monkeypatch `os.stat` to raise `FileNotFoundError` for one entry;
      `/api/files` returns 200 and omits that entry.

- [x] **B-57 (P1) The 4 GiB upload cap applied to every route, including login.**
      `create_app()` set one `MAX_CONTENT_LENGTH = MAX_UPLOAD_BYTES` (default
      4096 MiB) for the whole app and only shrank it for cover art. `login()`
      (`auth.py:165`) then called `request.get_json()`, so an unauthenticated
      `POST /api/login` with a multi-gigabyte JSON body was buffered in memory
      (Werkzeug keeps the raw bytes, the decoded string and the parsed objects,
      roughly 3x the body size) before any credential check. One request could
      exhaust the container.
      **Fix:** `REQUEST_BODY_BYTES` (8 MiB) is the app-wide default for login and
      JSON routes; `limit_request_body()` in `app.py` raises
      `request.max_content_length` only for `/api/upload` (`MAX_UPLOAD_BYTES`)
      and the cover-art routes (`COVER_UPLOAD_BYTES`). The 413 handler reports
      the matching limit.
      **Tests:** `test_auth.py::test_oversized_login_body_is_rejected_before_parsing`,
      `test_security.py::test_json_routes_use_the_small_body_limit` and
      `test_security.py::test_upload_keeps_its_larger_body_limit`.

## Metadata and file operations

- [x] **B-12 (P1) Deleting a field from a missing file returns 500, not 404.**
      `delete_metadata_field()` (`app.py:1594-1619`) has no existence check; a
      missing `.mp3` path is treated as a file, the writer returns `False`, and the
      route answers 500 "Failed to delete field". A missing path without an audio
      extension answers 400 "Unsupported file format" instead of 404.
      **Fix:** `os.path.isfile()` / `os.path.isdir()` checks up front -> 404 (and
      keep the folder branch's 404).
      **Test:** missing file and missing folder -> 404.

- [x] **B-13 (P1) Smart rename returns 500 for unreadable metadata or bad input.**
      `extract_metadata()` can return `None` for a corrupt supported file, and
      `generate_name_from_scheme()` then calls `None.get()`
      (`app.py:1988, 2044`). A non-string `scheme` raises in `re.findall`
      (`app.py:1868`).
      **Fix:** validate `scheme`/`path`/`isFolder` types up front; if metadata is
      `None`, return `400` with "Could not read metadata".
      **Test:** monkeypatch `extract_metadata` to return `None` for folder and file;
      non-string `scheme`; both -> 400 JSON.

- [x] **B-14 (P1) Cover endpoints can 500 when metadata cannot be re-read.**
      `update_file_picture_endpoint` (`app.py:1370`), the URL variant (`1411`) and
      `delete_cover_art` (`1653`) call `metadata.get(...)` on a potentially `None`
      result.
      **Fix:** guard with `(metadata or {}).get('picture')`.
      **Test:** monkeypatch `extract_metadata` -> `None`; response is 200/500 JSON
      without `AttributeError`.

- [x] **B-15 (P1) Cover-from-URL downloads before checking the file format.**
      `update_file_picture_from_url_endpoint()` (`app.py:1398-1408`) checks only
      `isfile`, spends a network request, then `update_file_picture()` returns
      `False` for an unsupported format and the route answers 500.
      **Fix:** `is_supported_audio()` check first -> 400, mirroring the file-upload
      route.
      **Test:** target `notes.txt` -> 400 and `fetch_image` is never called.

- [x] **B-16 (P2) Folder picture routes use the raw `MUSIC_FOLDER` for root.**
      `app.py:1480` and `1554` use `MUSIC_FOLDER` directly when `path == ""`, while
      every other route uses the resolved `MUSIC_ROOT`.
      **Fix:** use `safe_path('')` / `MUSIC_ROOT` consistently.
      **Test:** root folder picture update with a relative `MUSIC_FOLDER` behaves
      the same as `path: ""`.

- [x] **B-17 (P2) `save_cover_art_as_file` returns 500 on a corrupt picture.**
      `base64.b64decode()` (`app.py:1725-1745`) raises `binascii.Error` for a
      malformed `picture` payload; the generic handler turns it into 500.
      **Fix:** catch `binascii.Error`/`ValueError` -> 400.
      **Test:** tagged file with a broken data URI -> 400.

- [x] **B-18 (P2) `/api/image` serves any file type.**
      `serve_image()` (`app.py:1670`) only checks `isfile`; `/api/audio` does the
      same. It also duplicates the image MIME table used in `build_tree` and
      `_send_download`.
      **Fix:** restrict `/api/image` to the image extensions listed in the tree;
      move the MIME map to one constant (or `formats.py`).
      **Test:** `/api/image?path=track.mp3` -> 400; a real `.png` -> 200 with
      `image/png`.

- [x] **B-19 (P1) Text save accepts non-strings and is not atomic.**
      `save_text_file()` (`app.py:2301-2313`) calls `f.write(content)` without a
      type check (500 on an int/list) and truncates the file before writing (a
      failed write loses the `.lrc`).
      **Fix:** require `isinstance(content, str)` -> 400; write to a temp file in
      the same directory and `os.replace()`.
      **Test:** non-string content -> 400 and the original file is unchanged;
      monkeypatch the write to fail -> original content survives.
      Also add a size cap (see B-27).

- [x] **B-20 (P1) Reading a non-UTF-8 or oversized text file returns 500.**
      `get_text_file()` (`app.py:2282`) uses strict UTF-8 and reads the whole file.
      **Fix:** decode with `errors='replace'` or return `400` with a clear message;
      cap the read size (e.g. 1 MiB) and return 413/400.
      **Test:** Latin-1 `.lrc` and a file over the cap -> clear JSON error, no 500.

- [x] **B-21 (P2) `/api/logs` mishandles `lines <= 0`.**
      `all_logs[-lines:]` (`app.py:1785`) with `lines=0` returns everything and
      with a negative value returns an unexpected slice.
      **Fix:** clamp to `1..1000`.
      **Test:** `lines=0`, `-1`, `99999` return a bounded list.

## Tag backends

- [x] **B-22 (P1) GIF/BMP/WebP covers are stored as `image/jpeg`.**
      `detect_image_mime()` (`tag_backends.py:135-141`) only recognises JPEG and
      PNG and falls back to JPEG for everything else (including arbitrary bytes).
      `resolve_image_mime()` then trusts any client `image/*`.
      **Fix:** detect GIF/BMP/WebP by magic bytes; return `application/octet-stream`
      or raise for unknown data; prefer magic bytes over the client MIME.
      **Test:** round-trip a GIF, PNG, JPEG, WebP and BMP cover per backend; the
      stored MIME matches the bytes.

- [x] **B-23 (P2) LRC parsing is narrower than the format.**
      `lrc_to_sylt_events()` (`tag_backends.py:182-194`) requires exactly two
      decimal places and two-digit minutes, so `[0:12.34]` and `[00:12.345]` are
      silently dropped. `format_sylt_timestamp()` can print `[00:60.00]` for
      `59.999`.
      **Fix:** accept 1-2 digit minutes and 2-3 decimal places; normalise rounding
      before formatting. Document the supported subset in the docstring.
      **Test:** table-driven cases including boundary `59.999`, `60.0`, `[1:02.5]`.

- [x] **B-58 (P1) SYLT timestamps in MPEG-frame format were read as sample offsets.**
      `extract_sylt_text()` divided every non-millisecond timestamp by the
      sample rate, but ID3 `format=1` values count MPEG audio frames (384, 576
      or 1152 samples each). Synced lyrics from such files started at the
      beginning of the track.
      **Fix:** read the MPEG version and layer, convert frame counts to
      milliseconds, and leave `format=2` untouched. Writes still use absolute
      milliseconds.
      **Test:** `test_tag_backends.py::test_sylt_mpeg_frame_timestamps_use_the_audio_frame_duration`,
      `test_metadata.py::test_mpeg_frame_sylt_timestamps_are_read_as_milliseconds`.

## Addons and miscellaneous

- [x] **B-24 (P2) Addon GitHub links allow `http://` and credentials.**
      `_addon_github_url()` (`app.py:2349-2368`) accepts `http://` (mixed content on
      an HTTPS page) and `https://user:pass@github.com/...`.
      **Fix:** require `https`, reject `parsed.username`/`password`.
      **Test:** table of accepted/rejected URLs.

- [x] **B-25 (P2) Addon `limit` is unbounded and can be negative.**
      `search_songs()` / `search_albums()` (`app.py:2409, 2450`) pass any integer
      to the addon.
      **Fix:** clamp to `1..50`, default 5.
      **Test:** `limit=0`, `-1`, `10000` -> clamped value passed to a fake fetcher.

- [x] **B-26 (P2) `get_version_info()` performs a network call at import.**
      `app.py:488` calls GitHub with a 5 s timeout during startup; offline installs
      and tests pay the delay.
      **Fix:** do the first check lazily on `/api/version` (or in a background
      thread), keeping the cache and `DISABLE_VERSION_CHECK` behaviour.
      **Test:** import with a patched `requests.get` that would fail; startup is
      immediate; the first request populates the cache once.

- [x] **B-51 (P1) A prerelease `APP_VERSION` breaks the update check.**
      `_compare_versions()` (`routes/system.py`) ran `int()` over every
      dot-separated segment, so `v1.1.3-rc.1` raised
      `ValueError: invalid literal for int() with base 10: '3-rc'`. The broad
      `except` in `get_version_info()` swallowed it, so an rc image only logged
      the error and never cached the latest release; the `v1.1.3-rc.1` container
      build also failed its own tests and published no image.
      **Fix:** parse `v<major>.<minor>.<patch>[-pre.release]` into a comparable
      key: a numeric core padded so `1.1` equals `1.1.0`, plus semver
      prerelease identifiers (a final release sorts after its prereleases,
      numeric identifiers before alphanumeric, and `rc.10` after `rc.2`).
      Unparseable values still raise `ValueError`, so the offline/error fallback
      is unchanged.
      **Test:** `test_version.py::test_compare_versions_table` covers rc vs
      final and prerelease ordering; `test_a_prerelease_build_sees_the_final_release`
      pins an rc `APP_VERSION` against a mocked final release.

- [x] **B-27 (P2) Text writes are unbounded.**
      `/api/text/save` accepts up to the 4 GiB request limit for a `.lrc`.
      **Fix:** cap text content (e.g. 1 MiB) -> 413/400; mirror the read cap.
      **Test:** oversized content -> 413/400 and the original file unchanged.

- [x] **B-28 (P2) Upload creates target directories before validating the name.**
      `upload_file()` (`app.py:1006`) calls `os.makedirs()` before the filename
      check, so an invalid name still leaves a new empty folder.
      **Fix:** validate the filename first, then create the directory.
      **Test:** invalid name with a new `targetPath` leaves no folder.

- [x] **B-29 (P1) Pin the Flask version required by cover uploads.**
      `limit_cover_upload_size()` assigns `request.max_content_length`
      (`app.py:272`), a Flask 3.1+ feature; `backend/requirements.txt` just says
      `Flask`, so an older install breaks every cover upload with `AttributeError`.
      **Fix:** `Flask>=3.1,<4` (and pin the rest of the direct requirements as
      future hardening).
      **Test:** import-time assertion that the Flask version satisfies the floor;
      CI installs from the pinned requirements.

- [x] **B-30 (P0) Folder downloads can hang forever.**
      `iter_zip()` (`zip_stream.py:151`) announced completion with
      `chunks.put_nowait(_SENTINEL)`. When the consumer had not drained the last
      chunks, the bounded queue was full, the sentinel was silently dropped and the
      response generator blocked on `chunks.get()` for good: the worker thread
      finished, but the client never received the end of the archive. Found while
      running CI: `tests/test_downloads.py` hung in roughly one run out of four.
      **Fix:** deliver the sentinel with a bounded retry (give up only when the
      consumer is gone and `stop` is set) and let the consumer stop polling when
      the producer thread has exited.
      **Test:** `tests/test_zip_stream.py` - sentinel delivery on a full queue,
      no signal when the consumer left, and a full `iter_zip()` over a one-slot
      queue.

## Startup and credentials

- [x] **B-31 (P1) An invalid `AUTH_PASSWORD_HASH` crash-loops the app.**
      `config.py` raised `RuntimeError` at import when the hash did not parse, so
      the container restarted on every start and the UI never came up.
      **Fix:** log the validation error, discard the malformed hash, and generate a
      temporary password for this run instead of raising. The existing random
      credential block prints it. A valid hash still wins over `AUTH_PASSWORD`.
      **Test:** subprocess import with a malformed hash succeeds, clears
      `AUTH_PASSWORD_HASH`, generates a password different from the configured
      plaintext, and logs both the warning and the temporary credentials.

- [x] **B-52 (P2) Download and session tokens expire at a host-local time treated as UTC.**
      `create_download_token()` (`routes/downloads.py`) and `login()`
      (`auth.py`) used a naive `datetime.datetime.now()` for `exp`. PyJWT
      encodes a naive datetime as if it were UTC, so on a non-UTC host the
      120 s download link and the `TOKEN_EXPIRE_HOURS` session lived longer
      (east of UTC) or were already expired (west of UTC).
      **Fix:** use `datetime.datetime.now(datetime.timezone.utc)` in both places.
      **Test:** `test_download_token_expiry_is_absolute_utc` and
      `test_login_token_expiry_is_absolute_utc` decode the issued token and
      assert `exp` is the advertised lifetime from the real UTC now (run under
      `TZ=America/New_York` to reproduce the old failure).

## Frontend utilities

- [x] **B-32 (P2) Rounded lyrics timestamps can be written as `[00:60.00]`.**
      `secondsToTimestamp()` (`frontend/src/utils/timestamp.utils.js`) rounded the
      seconds field after splitting off the minutes, so `59.999` became
      `[00:60.00]`: a value `validateTimestampFormat()` rejects and players treat
      as invalid. Found by the first Vitest run.
      **Fix:** round to centiseconds first, then derive minutes, seconds and
      centiseconds so the value carries into the next minute.
      **Test:** `frontend/src/utils/__tests__/timestamp.utils.test.js` - `59.999`
      -> `[01:00.00]`; `lyrics.utils.test.js` - parsing `[00:59.999]` writes
      `[01:00.00]`.

## Frontend components

- [x] **B-33 (P2) The timestamp modal swallowed its own Enter and Escape keys.**
      `TimestampEditModal.svelte` installed a window `keydown` listener in the
      capture phase that called `stopPropagation()` for every key while the dialog
      was open. The event never reached the timestamp input, so Enter did not save
      and Escape did not close; the handlers in the input were dead code. Found by
      the component tests.
      **Fix:** let keys whose target is inside `.timestamp-editor` through to the
      dialog handlers; only stop keys headed for the app-wide shortcuts.
      **Test:** `frontend/src/components/__tests__/TimestampEditModal.test.js` -
      `saves on Enter and closes on Escape`.

- [x] **B-40 (P2) Smart rename all audio reported an empty folder after lazy tree loading.**
      `handleSmartRenameAllFiles()` (`TreeNode.svelte`) filtered `item.children`,
      but `/api/files/dir` returns directory entries without children; the tree
      renders them from `childrenByPath`. A lazily loaded folder therefore looked
      empty and the action only showed "No supported audio files found".
      **Fix:** load the folder through `onLoad` when it is not cached, then filter
      its cached children.
      **Test:** `frontend/src/components/__tests__/TreeNode.test.js` - `smart
      renames audio files from the lazy folder cache` and `loads an unexpanded
      folder before smart renaming all audio`.

## Frontend dialogs

- [x] **B-34 (P2) A failed addon fetch made the settings dialog retry forever.**
      `SettingsModal.svelte` opened `/api/addons` from an effect guarded by
      `!addonsFetched && !addonsLoading`. `addonsFetched` was only set on
      success, so a `500` (or any network failure) re-ran the effect as soon as
      `addonsLoading` flipped back to `false`: an endless request loop that
      kept the dialog busy. Found while writing the component tests.
      **Fix:** track `addonsAttempted` (set before the request, successful or
      not) so the effect fires once per open, and reset it when the dialog
      closes so reopening retries.
      **Test:** `frontend/src/components/__tests__/SettingsModal.test.js` -
      `reports addon load failures without retrying in a loop`.

- [x] **B-48 (P1) Closing the application logs left the app unresponsive.**
      `LogViewer.svelte` managed the dialog stack itself: its effect called
      `openDialog(panel)` and its cleanup called `closeDialog(panel)`. The
      effect runs before `bind:this` populates `panel`, so every cleanup
      unregistered `null` and the dialog stayed in the stack after it closed.
      `isOverlayOpen()` then reported an overlay forever, so F2, Delete, the
      tree keys and Space all stopped working, and a later dialog could close
      against a stale top entry and leave the page `inert`. Opening the logs
      from the Help modal's Logs button triggered it reliably, because that
      button closes Help and opens the logs in one gesture. The stack also
      never recovered: every later `syncInert()` walked up from a detached
      panel. `isOverlayOpen()` separate class-name list had another gap - it
      never recognised `.log-modal`, so shortcuts were live behind the log
      viewer even while it was open.
      **Fix:** `LogViewer` uses `dialogOpenEffect(panel, isOpen, onClose)` like
      every other dialog, which captures the panel it registered, restores
      focus to the opener and owns Escape; its custom window listener is gone.
      `isOverlayOpen()` reads the dialog stack (the single source of truth)
      instead of a class-name list.
      **Tests:** `frontend/src/components/__tests__/LogViewer.test.js` -
      `leaves the dialog stack when it closes` and `returns focus to the
      control that opened it`; `frontend/src/stores/__tests__/keyboard.store.test.js`
      - `treats an open dialog as an overlay, whatever it looks like` and
      `ignores shortcuts while a dialog is open`.

## Frontend app shell

- [x] **B-35 (P1) An empty library made the app reload `/api/files` forever.**
      `App.svelte` loaded the tree from an effect whenever
      `treeData.length === 0`. A successful response for a library with no files
      assigned `treeData = []`, which re-ran the effect, so the app sent
      `/api/files` continuously until it was closed. Found by the first `App`
      test.
      **Fix:** guard the automatic load with a `treeRequested` flag, and reset it
      when the session becomes unauthenticated so the next login loads again.
      **Test:** `frontend/src/__tests__/App.test.js` - `shows an empty library
    state`; `loads the tree again after logging out and back in`.

- [x] **B-41 (P1) A pending selection-scroll timer could outlive the app.**
      `scrollSelectedIntoView()` in `App.svelte` started a retry chain with
      `setTimeout` but never kept its id, so unmounting left the callback in the
      event loop. When the retry fired after the page (or the test DOM) was gone,
      `document.querySelector()` threw `ReferenceError: document is not defined`.
      The lazy tree made this reachable: a selected row can be in a folder that is
      not loaded yet, so the chain actually retries. It surfaced as flaky
      frontend CI failures after all tests had passed.
      **Fix:** keep one `scrollTimer` id, clear it before starting a new chain,
      clear it when the selection disappears, and clear it in the `onMount`
      cleanup.
      **Test:** `frontend/src/__tests__/App.test.js` - `clears a pending
      selection scroll when unmounted`.

- [x] **B-42 (P1) Folder overview stayed empty for folders loaded after selection.**
      `directAudioFiles` in `App.svelte` built the overview list with
      `getChildren(selectedFolder)`. That helper reads a plain module variable,
      so the derived list did not re-run when the lazy tree finished loading the
      selected folder. Selecting a folder that was not loaded yet left the
      overview with no files, and it showed "All files have selected metadata
      fields" even though the folder had audio. Refresh and toggling the
      overview could not fix it because the prop never updated.
      **Fix:** read `$childrenByPath.get(selectedFolder)` in the derived list so
      it re-runs when the folder arrives.
      **Test:** `frontend/src/__tests__/App.test.js` - `fills the direct folder
      overview after a lazy folder arrives`.

- [x] **B-43 (P1) Recursive folder overview reported no missing fields for nested folders.**
      With `recursiveOverview` enabled, the overview effect in `App.svelte` looked
      the selected folder up with `findNodeByPath(treeData, folderPath)`. The
      lazy tree only keeps root entries in `treeData`, so a nested folder was
      never found. The effect returned without starting the walk,
      `audioFilesInFolder` stayed empty, and the overview showed "All files have
      selected metadata fields" even when files were missing fields. Toggling the
      overview could not recover because the lookup failed the same way.
      **Fix:** fall back to a synthetic directory node built from the selected
      path, which `collectAudioFilesRecursively` then loads from the lazy cache.
      **Test:** `frontend/src/__tests__/App.test.js` - `keeps the recursive
      overview accurate for a nested selected folder`.

- [x] **B-44 (P1) Arrow keys stopped moving the tree cursor on non-ASCII folder names.**
      Row elements were identified as
      `tree-row-${path.replace(/[^a-zA-Z0-9]/g, "-")}` in both `App.svelte`
      (`rowIdFor`, used to focus and scroll the cursor row) and
      `TreeNode.svelte` (`rowId`, used to render the id). Every character
      outside `[A-Za-z0-9]` collapsed to a single `-`, so `そこに鳴る` and
      `ゆよゆっぺ` both became `tree-row------`, and `ピノキオピー` and
      `ミドリ` both became `tree-row-------`. `findRowElement` resolves the
      row with `getElementById`, which always returns the first match, so DOM
      focus stayed on the earlier duplicate while `activeRowPath` moved on.
      The next arrow key was then handled relative to the stale row, which
      looked like the cursor freezing: the cursor outline advanced while
      focus (and with it the selection styling) did not, and the folder after
      the collided one appeared to be selected with a dashed border.
      **Fix:** a shared `treeRowId(path, prefix)` in `tree.utils.js` encodes
      each disallowed character as `-<code point>` (e.g. `Zulu.flac` ->
      `tree-row-Zulu-2eflac`), so ids stay unique without changing the ASCII
      shape. Both call sites now use it.
      **Test:** `frontend/src/__tests__/App.test.js` - `keeps distinct row ids
      for non-ASCII folder names`, plus `treeRowId` cases in
      `frontend/src/utils/__tests__/tree.utils.test.js`.

- [x] **B-45 (P1) F2 after creating a folder renamed the folder that had focus before.**
      `handleCreateFolder` selected the new folder but left the keyboard cursor
      (`activeRowPath`) on the row it was on. F2 and Delete read the cursor in
      preference to the selection, so the next F2 renamed the previously focused
      folder. Renaming `Albums` to "New Folder" then collided with the folder
      that had just been created and surfaced as "An item with that name already
      exists", which looked like the new folder was not there.
      **Fix:** the create flow moves the cursor onto the new folder (and keeps
      the dashed outline visible, so it is clear which row F2 would rename).
      Both entry points create through `handleCreateFolder`, so the header
      button (root) and the context menu (inside a folder) share the fix.
      **Tests:** `frontend/src/__tests__/App.test.js` - `renames a folder
      created in the root from the header button` and `renames a folder
      created inside another folder`.

- [x] **B-46 (P1) F2 did nothing after a file was dragged into another folder.**
      A drag is not a click (`handleTreePointerUp` sets `suppressTreeClick`, so
      the follow-up click cannot select the drop target), and the drag itself
      only moved the file server-side. Afterwards nothing was selected and the
      cursor was empty, so `handleShortcutKeyDown` had no `target` and F2
      silently returned. When the file had been clicked before the drag, the
      selection and cursor still held the **old** path, so F2 opened a rename
      input for a row that no longer existed and nothing appeared.
      **Fix:** a completed drag puts the cursor on the dragged item, and
      `handleMove` remaps the cursor and the selection from the source path to
      the destination path, expands the destination folder and scrolls the
      moved row into view.
      **Tests:** `frontend/src/__tests__/App.test.js` - `renames a file that
      was dragged into a folder` and `follows a selected file into its new
      folder when it is moved`.

- [x] **B-47 (P1) F2 did nothing after Copy until the context menu was dismissed.**
      Two gaps met. The menu root stops click propagation
      (`onclick={(e) => e.stopPropagation()}`), so `handleClickOutside` never saw
      clicks inside it, and every menu action closes the menu explicitly -
      except Copy, so `isOverlayOpen()` stayed true and swallowed the tree
      shortcuts. `handleCopyItem` also cleared the selection, which left F2 with
      no target even once the menu was closed. Copying leaves the original in
      place, so clearing it was unnecessary in the first place.
      **Fix:** a `handleCopy` in `TreeNode.svelte` closes the menu before
      delegating, and `handleCopyItem` selects the copied item (file or folder)
      and puts the keyboard cursor on it instead of clearing them.
      Restoring the selection exposed a second half, fixed in the same change:
      the drop handler put the cursor on the dragged row unconditionally, so
      dragging the fresh copy away left the selection on the original and the
      cursor on the copy. The dashed cursor is hidden after a pointer gesture,
      so the two disagreed invisibly and F2/Delete acted on a row the user did
      not see as selected. The drop handler now only moves the cursor onto the
      dragged row when nothing is selected or the dragged row is the selected
      one; otherwise the cursor stays with the selection.
      **Tests:** `frontend/src/__tests__/App.test.js` - `closes the context menu
      and keeps F2 working after a copy`, the same for a folder, and `keeps the
      selection and the keyboard on the same row when a fresh copy is dragged`.

- [x] **B-55 (P2) A new folder showed the contents of a renamed or deleted
      folder that had the same name.**
      `stores/tree.store.js` caches folder children by path, but `handleRename`,
      `handleDelete` and `handleMove` in `App.svelte` only refreshed the parent
      folder. The cache entry for the vacated path survived, and the next
      `/api/files/dir` reload attached it to whatever new entry took the name
      (`loadDirectory` reuses `cache.get(entry.path)`), so creating a folder
      called `A` after renaming the old `A` to `B` rendered the old files until
      a full page refresh dropped the whole cache.
      **Fix:** `invalidateDirectory()` (already present but unused in the app)
      now drops the old and new paths in `handleRename`, the deleted path in
      `handleDelete` and the source/destination paths in `handleMove`, before
      the parent refresh. It also bumps a per-path load epoch and drops the
      matching in-flight request, so a load that was already on its way cannot
      repopulate an invalidated folder.
      **Tests:** `frontend/src/__tests__/App.test.js` - `does not show a renamed
      folder's files in a new folder with the same name`;
      `frontend/src/stores/__tests__/tree.store.test.js` - `ignores a load that
      was in flight when the folder was invalidated`.

- [x] **B-56 (P2) The folder overview reported an empty folder after a rename
      or move left the selected folder unloaded.**
      The direct overview list comes from the lazy cache (`directAudioFiles`
      reads `$childrenByPath`), and only expanding a tree row loads a folder.
      A folder that was selected, expanded and then collapsed had no cache
      entry under its new path after a rename or move and no expanded row to
      fetch it, so the overview showed "All files have selected metadata
      fields" until the folder was expanded again. This is distinct from B-42,
      which fixed the list not updating when a load was already in flight.
      **Fix:** while the overview is open, `App.svelte` loads the selected
      folder when its children are not cached and passes a `folderLoading`
      flag to `FolderOverview`, which shows its loading state instead of the
      empty summary until the fetch lands. The load is keyed to the selection,
      so rename, move and any other unloaded selection are covered.
      **Tests:** `frontend/src/__tests__/App.test.js` - `loads a selected folder
      for the overview after its cache is dropped`;
      `frontend/src/components/__tests__/FolderOverview.test.js` - `shows the
      loading state while the folder is still loading`.

## Lyrics editor

- [x] **B-36 (P2) Synced-lyrics timestamps lagged behind the live playback position.**
      The `c` shortcut in `LRCEditor.svelte` wrote the stored
      `currentPlaybackTime`, and `Player.svelte` answered `get-current-time`
      with its stored `currentTime`. Both values only change on `timeupdate`,
      which browsers fire about four times a second, so the written timestamp
      could be up to roughly a quarter of a second early depending on where the
      click landed. The timestamp dialog's "Use Current Playback Time" button
      read a stale prop the same way.
      **Credit:** found and fixed by [@bkoroglu1](https://github.com/bkoroglu1)
      in [PR #17](https://github.com/Jonny-Ponny/metadata-docker/pull/17).
      **Fix:** answer `get-current-time` with `player.currentTime`, and route the
      shortcut and the dialog button through `get-current-time` like the other
      capture paths.
      **Test:** `frontend/src/components/__tests__/Player.test.js` - `answers
      get-current-time with the live position, not the last timeupdate`;
      `LRCEditor.test.js` - `uses the live player time for the current-line
      shortcut`; `TimestampEditModal.test.js` - `fills in the current playback
      time`.

- [x] **B-37 (P2) The timestamp dialog's live-time button still showed a stale clock.**
      After the B-36 fix the button inserted the live playback position, but its
      label still rendered `(secondsToTimestamp(currentTime))` from the stored
      `currentTime` prop, so the hint and the inserted value could disagree by up
      to one `timeupdate` interval. That prop was then only used for the label.
      **Fix:** label the button "Use Current Playback Time" and drop the unused
      `currentTime` prop and its pass-through in `LRCEditor.svelte`.
      **Test:** `frontend/src/components/__tests__/TimestampEditModal.test.js` -
      `does not label the current-time button with a stale timestamp`.

- [x] **B-38 (P2) Syncing the current line scrolled the editor down by a line.**
      The `c` shortcut applied the timestamp and then re-equalised the column
      heights. `equalizeAllLineHeights()` resets the heights before re-applying
      them in a frame, which shifts the scroll position; the next-line shortcut
      already started a scroll before equalising, so only `c` drifted. The line
      the user was editing moved off-centre and stayed there until the next sync
      scrolled again.
      **Fix:** share the scroll-then-equalise helper between both shortcuts so
      the synced line stays in view.
      **Test:** `frontend/src/components/__tests__/LRCEditor.test.js` - `keeps
      the current line in view when syncing with the c shortcut`.

- [x] **B-49 (P2) The player was inert and Space dead while the lyrics editor was open.**
      The dialog stack marks everything outside the open panel `inert`, which
      includes the player bar. The bar was already raised above the editor's
      overlay, but `inert` also blocks pointer events, so play, pause, seek and
      volume did nothing. Space hit `isOverlayOpen()` in `App.svelte`, so it
      neither played nor paused, and the browser's own Space action could
      activate a focused editor button instead.
      **Fix:** mark the player bar `data-dialog-companion` and skip companions
      in `hidingOutside()`; mark the lyrics panel `data-player-space` and let
      `topDialogTakesPlayerSpace()` exempt it from the overlay guard, so Space
      controls playback there. Other dialogs keep their native Space handling
      (settings checkboxes, for example).
      **Tests:** `frontend/src/utils/__tests__/focus.utils.test.js` - `keeps a
      dialog companion interactive`; `frontend/src/stores/__tests__/keyboard.store.test.js`
      - `leaves Space to dialogs unless the top one opts in`;
      `frontend/src/__tests__/App.test.js` - `keeps the player usable and Space
      playing in the lyrics editor`.

- [x] **B-50 (P2) The highlight stopped on the line before an empty lyric line.**
      Blank lines are stored as `[--:--.--]` placeholders, and
      `updateActiveLine()` took the *next array entry* as the end of the current
      line's interval. When that entry was a placeholder it used
      `Number.MAX_VALUE` and stopped looking, so a file like
      `[00:10.00] first` / blank / `[00:20.00] next` kept line 1 active for the
      rest of the song and the highlight never reached the lines below it.
      **Fix:** a pure `findActiveLine()` in `utils/lyrics.utils.js` returns the
      last timed line at or before the playback position, skipping untimed
      lines; the component uses it instead of walking the raw array.
      **Test:** `frontend/src/utils/__tests__/lyrics.utils.test.js` - `moves
      past a placeholder to the next timed line`; `frontend/src/components/__tests__/LRCEditor.test.js`
      - `moves the active line past an untimed line`.

## Player

- [x] **B-39 (P2) A seek made before the track metadata loaded was dropped.**
      `seekToTime()` queued the seek by setting `waitingForMetadata` and adding
      its own `loadedmetadata` listener. The listener installed in `onMount` ran
      first and cleared the flag, so the queued seek was skipped. Clicking a
      lyric timestamp (or seeking a freshly selected track) before the duration
      was known left playback at 0:00.
      **Fix:** store the target in `pendingSeekTime` and resolve it in the
      single `loadedmetadata` handler once the duration is known.
      **Test:** `frontend/src/components/__tests__/Player.test.js` - `performs a
      seek requested before the metadata loads`.

- [x] **B-53 (P1) Seeking a range stream restarted the source while its request
      was still open, and the element then refused every later source.**
      Every seek on a loading stream cleared `src` and asked the app for a
      fresh token, so the first chunk was still being delivered when the
      element was detached from it. On a throttled link (4G) that left the
      element reporting `MEDIA_ERR_SRC_NOT_SUPPORTED` for the cleared source and
      then for each new token URL, while `currentSrc` still pointed at the old
      request. The guards added for the abort window (`reloading`,
      `restartInFlight`, `isAbortOfRestart`) treated each failure as the seek's
      own abort, so no recovery ran, the bar collapsed, and only selecting
      another file recovered playback.
      **Fix:** `seek()` and `seekToTime()` move within the source as soon as it
      has metadata (`readyState >= 1`), even while its request is open, and only
      fall back to a restart when there is no playable source or no metadata to
      seek within. That also covers a seek made while the first chunk is still
      arriving and a seek made while a restart's replacement is loading:
      restarting either detached an open request again and wedged the element
      the same way. A seek before the metadata still queues its target.
      `canStartStream()` treats a source the app supplied but which never
      started loading as unplayable, so Play asks for a fresh one instead of
      calling `play()` on it.
      **Tests:** `frontend/src/components/__tests__/Player.test.js` - `moves a
      seek within the buffered source instead of restarting it`, `moves a seek
      within a source that has only its metadata`, `keeps a seek in place while
      the replacement of a restart loads`; `frontend/src/__tests__/App.test.js` -
      `seeks in place while the stream has data and restarts only when it has
      none`, `seeks in place while a freshly selected stream is still loading`.

- [x] **B-54 (P1) Chromium stream requests answered 500 when the file's
      validator matched.**
      `_serve_audio_file()` handled the range with `make_conditional()`, then
      treated a `206` as stale whenever `is_resource_modified()` reported the
      resource unchanged. Chromium caches the ETag per file rather than per
      token URL, so its next range request for that file carried the ETag in
      `If-None-Match` and the condition was true on nearly every seek. The
      fallback rewound the response through `response.response._file`, but
      werkzeug 3.1 wraps the body in `_RangeWrapper`, which has no `_file`: the
      route raised `AttributeError` and answered 500. Chromium then reported
      `PIPELINE_ERROR_READ` and the player stalled.
      **Fix:** drop the fallback. `make_conditional()` already follows RFC 9110
      for `If-Range` (a stale validator leaves the response a full 200), and a
      matching `If-None-Match` is not a stale range: the 206 is what the media
      element needs.
      **Tests:** `tests/test_audio_stream.py` -
      `test_stream_serves_a_range_when_if_none_match_matches`,
      `test_stream_serves_a_range_when_if_modified_since_matches`.

## Regression tests

Each bug above is pinned by at least one test, so a fix cannot be reverted
silently.

| Bug  | Test                                                                                                                 |
| ---- | -------------------------------------------------------------------------------------------------------------------- |
| B-01 | `test_library_root.py::test_delete_cannot_remove_the_library_root`                                                   |
| B-02 | `test_library_root.py::test_mkdir_cannot_create_the_library_root`                                                    |
| B-03 | `test_library_root.py::test_copy_cannot_duplicate_the_library_root`                                                  |
| B-04 | `test_security.py::test_empty_music_folder_falls_back_to_the_default`                                                |
| B-05 | `test_rename.py::test_rename_cannot_overwrite_an_existing_file`                                                      |
| B-06 | `test_move.py::test_move_cannot_move_a_folder_into_itself`                                                           |
| B-07 | `test_upload.py::test_concurrent_upload_keeps_both_files`                                                            |
| B-08 | `test_api_contract.py::test_json_routes_reject_invalid_bodies`                                                       |
| B-09 | `test_config.py::test_invalid_integer_env_falls_back_to_the_default`                                                 |
| B-10 | `test_tree.py::test_natural_key_handles_digits_int_rejects`                                                          |
| B-11 | `test_tree.py::test_file_tree_skips_a_file_that_disappears_mid_walk`                                                 |
| B-12 | `test_metadata_endpoints.py::test_delete_field_from_a_missing_path_returns_404`                                      |
| B-13 | `test_metadata_endpoints.py::test_smart_rename_rejects_unreadable_metadata_for_a_file`                               |
| B-14 | `test_metadata_endpoints.py::test_cover_upload_can_reread_missing_metadata`                                          |
| B-15 | `test_metadata_endpoints.py::test_cover_from_url_checks_the_format_before_fetching`                                  |
| B-16 | `test_metadata_endpoints.py::test_root_folder_cover_uses_the_resolved_library_root`                                  |
| B-17 | `test_metadata_endpoints.py::test_save_cover_as_file_rejects_corrupt_base64`                                         |
| B-18 | `test_metadata_endpoints.py::test_image_endpoint_only_serves_images`                                                 |
| B-19 | `test_text_logs.py::test_text_save_rejects_non_string_content`                                                       |
| B-20 | `test_text_logs.py::test_text_read_replaces_invalid_utf8`                                                            |
| B-21 | `test_text_logs.py::test_log_line_count_is_clamped`                                                                  |
| B-22 | `test_tag_backends.py::test_detect_image_mime_reads_magic_bytes`                                                     |
| B-23 | `test_tag_backends.py::test_lrc_timestamps_accept_the_common_subset`                                                 |
| B-24 | `test_addons.py::test_addon_github_url_rejects_unsafe_values`                                                        |
| B-25 | `test_addons.py::test_addon_limit_is_clamped`                                                                        |
| B-26 | `test_version.py::test_import_does_not_call_github_and_the_first_check_is_cached`                                    |
| B-27 | `test_text_logs.py::test_text_save_rejects_oversized_content`                                                        |
| B-28 | `test_upload.py::test_invalid_filename_does_not_create_the_target_folder`                                            |
| B-29 | `test_config.py::test_installed_flask_supports_per_request_upload_limits`                                            |
| B-30 | `test_zip_stream.py::test_sentinel_waits_for_queue_space`                                                            |
| B-31 | `test_config.py::test_invalid_password_hash_generates_a_temporary_password`                                          |
| B-32 | `frontend/src/utils/__tests__/timestamp.utils.test.js` - `secondsToTimestamp` rounds to centiseconds                 |
| B-33 | `frontend/src/components/__tests__/TimestampEditModal.test.js` - `saves on Enter and closes on Escape`               |
| B-34 | `frontend/src/components/__tests__/SettingsModal.test.js` - `reports addon load failures without retrying in a loop` |
| B-35 | `frontend/src/__tests__/App.test.js` - `shows an empty library state`                                                |
| B-36 | `frontend/src/components/__tests__/Player.test.js` - `answers get-current-time with the live position, not the last timeupdate` |
| B-37 | `frontend/src/components/__tests__/TimestampEditModal.test.js` - `does not label the current-time button with a stale timestamp` |
| B-38 | `frontend/src/components/__tests__/LRCEditor.test.js` - `keeps the current line in view when syncing with the c shortcut` |
| B-39 | `frontend/src/components/__tests__/Player.test.js` - `performs a seek requested before the metadata loads` |
| B-40 | `frontend/src/components/__tests__/TreeNode.test.js` - `smart renames audio files from the lazy folder cache` |
| B-41 | `frontend/src/__tests__/App.test.js` - `clears a pending selection scroll when unmounted` |
| B-42 | `frontend/src/__tests__/App.test.js` - `fills the direct folder overview after a lazy folder arrives` |
| B-43 | `frontend/src/__tests__/App.test.js` - `keeps the recursive overview accurate for a nested selected folder` |
| B-44 | `frontend/src/__tests__/App.test.js` - `keeps distinct row ids for non-ASCII folder names` |
| B-45 | `frontend/src/__tests__/App.test.js` - `renames a folder created in the root from the header button` |
| B-46 | `frontend/src/__tests__/App.test.js` - `renames a file that was dragged into a folder` |
| B-47 | `frontend/src/__tests__/App.test.js` - `closes the context menu and keeps F2 working after a copy` |
| B-48 | `frontend/src/components/__tests__/LogViewer.test.js` - `leaves the dialog stack when it closes` |
| B-49 | `frontend/src/__tests__/App.test.js` - `keeps the player usable and Space playing in the lyrics editor` |
| B-50 | `frontend/src/utils/__tests__/lyrics.utils.test.js` - `moves past a placeholder to the next timed line`   |
| B-51 | `test_version.py::test_a_prerelease_build_sees_the_final_release`                                                    |
| B-52 | `test_downloads.py::test_download_token_expiry_is_absolute_utc`, `test_auth.py::test_login_token_expiry_is_absolute_utc` |
| B-53 | `frontend/src/components/__tests__/Player.test.js` - `moves a seek within the buffered source instead of restarting it` |
|      | `frontend/src/components/__tests__/Player.test.js` - `moves a seek within a source that has only its metadata` |
|      | `frontend/src/components/__tests__/Player.test.js` - `keeps a seek in place while the replacement of a restart loads` |
|      | `frontend/src/__tests__/App.test.js` - `seeks in place while the stream has data and restarts only when it has none` |
|      | `frontend/src/__tests__/App.test.js` - `seeks in place while a freshly selected stream is still loading` |
| B-54 | `test_audio_stream.py::test_stream_serves_a_range_when_if_none_match_matches`, `test_audio_stream.py::test_stream_serves_a_range_when_if_modified_since_matches` |
| B-55 | `frontend/src/__tests__/App.test.js` - `does not show a renamed folder's files in a new folder with the same name`, `frontend/src/stores/__tests__/tree.store.test.js` - `ignores a load that was in flight when the folder was invalidated` |
| B-56 | `frontend/src/__tests__/App.test.js` - `loads a selected folder for the overview after its cache is dropped`, `frontend/src/components/__tests__/FolderOverview.test.js` - `shows the loading state while the folder is still loading` |
| B-57 | `test_auth.py::test_oversized_login_body_is_rejected_before_parsing`, `test_security.py::test_json_routes_use_the_small_body_limit`, `test_security.py::test_upload_keeps_its_larger_body_limit`, `test_config.py::test_non_upload_requests_use_a_small_default_body_limit` |
| B-58 | `test_tag_backends.py::test_sylt_mpeg_frame_timestamps_use_the_audio_frame_duration`, `test_metadata.py::test_mpeg_frame_sylt_timestamps_are_read_as_milliseconds` |

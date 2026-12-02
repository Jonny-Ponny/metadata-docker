<script>
  import {
    settings,
    saveSettings,
    ALLOWED_VARIABLES,
    OVERVIEW_FIELD_NAMES,
    FIELD_METADATA,
    toast,
    defaultColors,
    sanitizeHoldDuration,
    DEFAULT_HOLD_DURATIONS,
    HOLD_DURATION_MIN,
    HOLD_DURATION_MAX,
    keepFocusInDialog,
    keepTabInDialog,
    dialogOpenEffect,
    openSelectOnEnter,
  } from "../utils/index.js";

  /**
   * @typedef {Object} AddonInfo
   * @property {string} id
   * @property {string} name
   * @property {string} [version]
   * @property {string} [description]
   * @property {string} [github]
   * @property {string[]} [methods]
   * @property {string[]} [required_env_vars]
   */

  /**
   * @typedef {Object} Props
   * @property {boolean} [isOpen]
   * @property {() => void} onClose
   */

  /** @type {Props} */
  let { isOpen, onClose } = $props();

  // Local state for form - initialize from settings. Settings are a fixed form
  // plus user-editable colour keys, so keep the values loosely typed.
  let localSettings = $state(
    /** @type {Record<string, any>} */ ({ ...$settings }),
  );

  // Refs for input elements
  let folderInputRef = $state(/** @type {HTMLInputElement | null} */ (null));
  let panel = $state(/** @type {HTMLDivElement | null} */ (null));
  let fileInputRef = $state(/** @type {HTMLInputElement | null} */ (null));

  // Addon state
  let addons = $state(/** @type {AddonInfo[]} */ ([]));
  let addonsLoading = $state(false);
  let addonsError = $state(/** @type {string | null} */ (null));
  // Tracks an attempt, successful or not. Retrying from the open effect on
  // failure looped forever and hammered /api/addons.
  let addonsAttempted = $state(false);

  // Mock data for preview
  const mockMetadata = {
    title: "THE DYING MESSAGE",
    album: "悪巫山戯",
    artist: "鬱P",
    albumArtist: "鬱P",
    date: "2013-08-07",
    trackNumber: "12",
    diskNumber: "1",
    releaseType: "Album",
  };

  /**
   * @param {unknown} value
   * @returns {string}
   */
  function extractYear(value) {
    const match = String(value ?? "").match(/(?<!\d)(?:18|19|20)\d{2}(?!\d)/);
    return match ? match[0] : "";
  }

  // Generate preview from scheme
  /**
   * @param {string} scheme
   * @param {boolean} [isFile]
   * @returns {string}
   */
  function getPreview(scheme, isFile = false) {
    if (!scheme) return isFile ? "filename.flac" : "Folder Name";

    let preview = scheme;

    // Replace variables with mock data
    preview = preview.replace(/\[TITLE\]/g, mockMetadata.title);
    preview = preview.replace(/\[ALBUM\]/g, mockMetadata.album);
    preview = preview.replace(/\[ARTIST\]/g, mockMetadata.artist);
    preview = preview.replace(/\[ALBUMARTIST\]/g, mockMetadata.albumArtist);
    preview = preview.replace(/\[YYYY\]/g, extractYear(mockMetadata.date));
    preview = preview.replace(/\[TRACK\]/g, mockMetadata.trackNumber);
    preview = preview.replace(
      /\[DISK\]/g,
      mockMetadata.diskNumber.padStart(2, "0"),
    );
    preview = preview.replace(/\[RELEASETYPE\]/g, mockMetadata.releaseType);

    // Clean up
    preview = preview.replace(/\s+/g, " ").trim();

    // Replace spaces with underscores if option is checked
    if (isFile && localSettings.replaceSpacesInFiles) {
      preview = preview.replace(/ /g, "_");
    } else if (!isFile && localSettings.replaceSpacesInFolders) {
      preview = preview.replace(/ /g, "_");
    }

    // Add extension for file preview
    if (isFile) {
      return preview + ".flac";
    }

    return preview || "Folder Name";
  }

  // Escape closes the settings, and only when nothing is open on top of them.
  $effect(() => dialogOpenEffect(panel, isOpen, handleCancel));

  /**
   * @param {MouseEvent} e
   */
  function handleModalClick(e) {
    e.stopPropagation();
  }

  function handleSave() {
    // Normalize before persisting: an empty or out-of-range number input must
    // not produce an unusable hold time.
    saveSettings({
      ...localSettings,
      holdApplyDuration: sanitizeHoldDuration(
        localSettings.holdApplyDuration,
        DEFAULT_HOLD_DURATIONS.apply,
      ),
      holdTagDeleteDuration: sanitizeHoldDuration(
        localSettings.holdTagDeleteDuration,
        DEFAULT_HOLD_DURATIONS.tagDelete,
      ),
      holdDeleteDuration: sanitizeHoldDuration(
        localSettings.holdDeleteDuration,
        DEFAULT_HOLD_DURATIONS.delete,
      ),
    });
    onClose();
  }

  function handleCancel() {
    localSettings = { ...$settings }; // Reset to saved settings
    onClose();
  }

  /**
   * @param {"folder" | "file"} type
   * @param {string} variable
   */
  function insertVariable(type, variable) {
    const inputElement = type === "folder" ? folderInputRef : fileInputRef;

    if (!inputElement) {
      // Fallback to appending at the end if input ref not available
      if (type === "folder") {
        localSettings.folderScheme += variable;
      } else {
        localSettings.fileScheme += variable;
      }
      localSettings = { ...localSettings };
      return;
    }

    const start = inputElement.selectionStart ?? 0;
    const end = inputElement.selectionEnd ?? start;
    const currentValue =
      type === "folder" ? localSettings.folderScheme : localSettings.fileScheme;

    // Insert at cursor position
    const newValue =
      currentValue.substring(0, start) + variable + currentValue.substring(end);

    if (type === "folder") {
      localSettings.folderScheme = newValue;
    } else {
      localSettings.fileScheme = newValue;
    }

    // Trigger reactivity
    localSettings = { ...localSettings };

    // Restore cursor position after the inserted variable
    setTimeout(() => {
      inputElement.focus();
      inputElement.setSelectionRange(
        start + variable.length,
        start + variable.length,
      );
    }, 0);
  }

  // Reset local settings when modal opens
  $effect(() => {
    if (isOpen) {
      localSettings = { ...$settings };
    }
  });

  // Variable descriptions
  /** @type {Record<string, string>} */
  const variableDescriptions = {
    TITLE:
      "Song title. Fundamental field that identifies the specific name of an individual piece of music",
    ALBUM:
      "Album name. Field used to store the name of the collection a song belongs to",
    ARTIST:
      "Artist name. Identifies the specific performer(s) for a single song",
    ALBUMARTIST:
      "Album artist. Specific field used to identify the primary artist or group responsible for an entire album. It is separate from the standard Artist (or Track Artist) tag, which identifies the performer(s) on an individual song",
    YYYY: "Year (from date field)",
    TRACK: "Track number (padded: 01, 02, etc.)",
    DISK: "Disk number (padded: 01, 02, etc.)",
    RELEASETYPE: "Release type (Album, EP, Single, etc.)",
  };

  async function fetchAddons() {
    if (addonsAttempted || addonsLoading) return;
    addonsAttempted = true;
    addonsLoading = true;
    addonsError = null;
    try {
      const response = await fetch("/api/addons");
      if (!response.ok)
        throw new Error(`Failed to fetch addons (${response.status})`);
      const data = await response.json();
      addons = data.fetchers || [];
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      addonsError = message;
      toast.error("Error fetching addons:" + message);
    } finally {
      addonsLoading = false;
    }
  }

  /**
   * @param {unknown} version
   * @returns {string}
   */
  function formatAddonVersion(version) {
    const value = String(version ?? "").trim();
    if (!value) return "";
    return /^v/i.test(value) ? value : `v${value}`;
  }

  // Trigger fetch when modal opens
  $effect(() => {
    if (isOpen && !addonsAttempted) {
      fetchAddons();
    }
    if (!isOpen) {
      // Allow a fresh attempt the next time the modal opens.
      addonsAttempted = false;
      addonsError = null;
    }
  });

  // Helper to toggle a field in overviewFields
  /**
   * @param {string} field
   */
  function toggleOverviewField(field) {
    const index = localSettings.overviewFields.indexOf(field);
    if (index >= 0) {
      localSettings.overviewFields = localSettings.overviewFields.filter(
        (/** @type {string} */ f) => f !== field,
      );
    } else {
      localSettings.overviewFields = [...localSettings.overviewFields, field];
    }
    // Trigger reactivity
    localSettings = { ...localSettings };
  }
</script>

{#if isOpen}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="settings-modal-overlay" onclick={handleCancel}>
    <div
      class="settings-modal"
      role="dialog"
      aria-modal="true"
      aria-label="Settings"
      tabindex="-1"
      bind:this={panel}
      onkeydown={keepTabInDialog}
      onfocusin={keepFocusInDialog}
      onclick={handleModalClick}
    >
      <!-- Header -->
      <div class="settings-modal-header">
        <h2>Settings</h2>
        <button class="close-btn" onclick={handleCancel} title="Close (Esc)">
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
            <path
              d="M15 5L5 15M5 5L15 15"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
            />
          </svg>
        </button>
      </div>

      <!-- Content -->
      <!-- tabindex="-1": Firefox puts scrollable regions in the tab order, so
           Tab from the close button landed on this pane (showing the header
           border) instead of the first setting. The explicit tabindex opts out;
           arrow keys still scroll it once focus is on a control inside. -->
      <div class="settings-content" tabindex="-1">
        <!-- General Settings -->
        <div class="settings-section">
          <h3>General</h3>
          <div class="setting-item">
            <label class="checkbox-label">
              <input
                type="checkbox"
                bind:checked={localSettings.allowDeleteKey}
              />
              <span>Allow Delete key to delete files/folders</span>
            </label>
            <p class="setting-description">
              When enabled, pressing Delete while a file/folder is selected will
              delete it immediately.
            </p>
          </div>
          <div class="setting-item">
            <label class="checkbox-label">
              <input
                type="checkbox"
                bind:checked={localSettings.enablePlayer}
              />
              <span>Enable audio player</span>
            </label>
            <p class="setting-description">
              When disabled, audio files won't be loaded when selected.
            </p>
          </div>
          <div class="setting-item">
            <label class="checkbox-label">
              <input
                type="checkbox"
                bind:checked={localSettings.rangeStreaming}
              />
              <span>Stream audio with range requests</span>
            </label>
            <p class="setting-description">
              Loads only the parts of a track the player needs instead of the
              whole file, and pauses playback while its tags are being saved.
              Experimental; requires the player to be enabled.
            </p>
          </div>
        </div>

        <!-- Folder Renaming Scheme -->
        <div class="settings-section">
          <h3>Folder Renaming Scheme</h3>
          <p class="section-description">
            This scheme will be used when renaming folders. Variables in
            [BRACKETS] will be replaced with actual values.
          </p>

          <div class="scheme-input-group">
            <input
              bind:this={folderInputRef}
              type="text"
              class="scheme-input"
              bind:value={localSettings.folderScheme}
              placeholder="e.g., [[YYYY]]_[ARTIST]_[ALBUM]"
            />
          </div>

          <div class="variable-buttons">
            <strong>Click to insert variables:</strong>
            <div class="variable-tags">
              {#each Object.keys(ALLOWED_VARIABLES) as variable (variable)}
                <button
                  class="variable-tag"
                  onclick={() => insertVariable("folder", `[${variable}]`)}
                  title={variableDescriptions[variable]}
                >
                  [{variable}]
                </button>
              {/each}
            </div>
          </div>

          <div class="example-preview">
            <strong>Preview:</strong>
            <code class="preview-scheme"
              >{localSettings.folderScheme || "[[YYYY]]_[ARTIST]_[ALBUM]"}</code
            >
            <span class="example-arrow">→</span>
            <code class="preview-result"
              >{getPreview(localSettings.folderScheme)}</code
            >
          </div>

          <div class="setting-item" style="margin-top: 12px;">
            <label class="checkbox-label">
              <input
                type="checkbox"
                bind:checked={localSettings.replaceSpacesInFolders}
              />
              <span
                >Replace spaces with underscores when smart renaming folders</span
              >
            </label>
            <p class="setting-description">
              When enabled, all spaces in the generated folder name will be
              replaced with underscores (_).
            </p>
          </div>
        </div>

        <!-- File Renaming Scheme -->
        <div class="settings-section">
          <h3>File Renaming Scheme</h3>
          <p class="section-description">
            This scheme will be used when renaming files. The file extension
            will be automatically preserved.
          </p>

          <div class="scheme-input-group">
            <input
              bind:this={fileInputRef}
              type="text"
              class="scheme-input"
              bind:value={localSettings.fileScheme}
              placeholder="e.g., [TRACK]_[TITLE]"
            />
          </div>

          <div class="variable-buttons">
            <strong>Click to insert variables:</strong>
            <div class="variable-tags">
              {#each Object.keys(ALLOWED_VARIABLES) as variable (variable)}
                <button
                  class="variable-tag"
                  onclick={() => insertVariable("file", `[${variable}]`)}
                  title={variableDescriptions[variable]}
                >
                  [{variable}]
                </button>
              {/each}
            </div>
          </div>

          <div class="example-preview">
            <strong>Preview:</strong>
            <code class="preview-scheme"
              >{localSettings.fileScheme || "[TRACK]_[TITLE]"}</code
            >
            <span class="example-arrow">→</span>
            <code class="preview-result"
              >{getPreview(localSettings.fileScheme, true)}</code
            >
          </div>

          <div class="setting-item" style="margin-top: 12px;">
            <label class="checkbox-label">
              <input
                type="checkbox"
                bind:checked={localSettings.replaceSpacesInFiles}
              />
              <span
                >Replace spaces with underscores when smart renaming files</span
              >
            </label>
            <p class="setting-description">
              When enabled, all spaces in the generated file name will be
              replaced with underscores (_).
            </p>
          </div>

          <p class="note">
            <strong>Note:</strong> Only the variables shown above will be replaced.
            Any other text, brackets, or symbols will stay exactly as written.
          </p>
        </div>
        <!-- FolderOverview section -->
        <div class="settings-section">
          <h3>Folder Overview</h3>
          <p class="section-description">
            Select which metadata fields should be checked in the folder
            overview. Only the selected fields will be reported as missing.
          </p>
          <div class="field-checkboxes">
            {#each OVERVIEW_FIELD_NAMES as field (field)}
              {@const meta = FIELD_METADATA[field]}
              {@const label = meta?.label || field}
              {@const description = meta?.description || ""}
              <label class="field-checkbox-label" title={description}>
                <input
                  type="checkbox"
                  checked={localSettings.overviewFields.includes(field)}
                  onchange={() => toggleOverviewField(field)}
                />
                <span>{label}</span>
              </label>
            {/each}
          </div>
          <p class="note">
            <strong>Note:</strong> Only these fields will be considered when checking
            files in a folder.
          </p>
          <div class="setting-item">
            <label class="checkbox-label">
              <input
                type="checkbox"
                bind:checked={localSettings.recursiveOverview}
              />
              <span>Recursive overview</span>
            </label>
            <p class="setting-description">
              When enabled, the folder overview will scan subfolders. May be
              slower.
            </p>
          </div>
        </div>

        <!-- Hold Durations -->
        <details class="settings-section settings-collapsible">
          <summary class="settings-collapsible-summary">
            <h3>Hold Durations</h3>
            <span class="summary-chevron">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
                <path
                  d="M9 18l6-6-6-6"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
              </svg>
            </span>
          </summary>
          <p class="section-description">
            How long to hold a button before its action runs. Shorter times are
            faster; longer times are harder to trigger by accident. Values are
            clamped to {HOLD_DURATION_MIN}&ndash;{HOLD_DURATION_MAX} ms.
          </p>
          <div class="setting-item">
            <label class="select-label" for="hold-apply"
              >Apply a tag or cover to the whole folder</label
            >
            <div class="duration-input-row">
              <input
                id="hold-apply"
                class="setting-number"
                type="number"
                min={HOLD_DURATION_MIN}
                max={HOLD_DURATION_MAX}
                step="100"
                bind:value={localSettings.holdApplyDuration}
              />
              <span>ms</span>
            </div>
            <p class="setting-description">
              The folder button next to a tag field or the cover art applies the
              current value to every file in the folder.
            </p>
          </div>
          <div class="setting-item">
            <label class="select-label" for="hold-tag-delete"
              >Delete a tag field or cover art</label
            >
            <div class="duration-input-row">
              <input
                id="hold-tag-delete"
                class="setting-number"
                type="number"
                min={HOLD_DURATION_MIN}
                max={HOLD_DURATION_MAX}
                step="100"
                bind:value={localSettings.holdTagDeleteDuration}
              />
              <span>ms</span>
            </div>
            <p class="setting-description">
              The trash button next to a tag field or the cover-art delete
              button. Deletes the tag from the current file or, when folder mode
              is on, from the folder.
            </p>
          </div>
          <div class="setting-item">
            <label class="select-label" for="hold-delete"
              >Delete a file or folder</label
            >
            <div class="duration-input-row">
              <input
                id="hold-delete"
                class="setting-number"
                type="number"
                min={HOLD_DURATION_MIN}
                max={HOLD_DURATION_MAX}
                step="100"
                bind:value={localSettings.holdDeleteDuration}
              />
              <span>ms</span>
            </div>
            <p class="setting-description">
              The hold-to-delete item in a file or folder's context menu. This
              is the most destructive action, so it defaults to 1500 ms.
            </p>
          </div>
        </details>

        <!-- Uploads -->
        <details class="settings-section settings-collapsible">
          <summary class="settings-collapsible-summary">
            <h3>Uploads</h3>
            <span class="summary-chevron">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
                <path
                  d="M9 18l6-6-6-6"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
              </svg>
            </span>
          </summary>
          <div class="setting-item">
            <label class="select-label" for="upload-conflict">
              When the destination file already exists
            </label>
            <select
              id="upload-conflict"
              class="setting-select"
              bind:value={localSettings.uploadDuplicates}
              onkeydown={(event) => openSelectOnEnter(event)}
            >
              <option value="skip-identical"
                >Skip identical, rename different</option
              >
              <option value="keep-both">Keep both (rename the new file)</option>
            </select>
            <p class="setting-description">
              "Skip identical" leaves a file with the same name and size
              untouched, so re-dropping a folder only uploads what changed. A
              file with the same name but a different size is added as "name
              (1)". "Keep both" always renames the incoming file.
            </p>
          </div>
        </details>

        <!-- Color Customization -->
        <div class="settings-section">
          <h3>Color Customization</h3>
          <p class="section-description">Main accent and badge colors</p>

          <div class="color-picker-grid">
            {#each [{ key: "color-primary", label: "Main accent" }, { key: "color-badge-audio", label: "Audio badge" }, { key: "color-badge-image", label: "Image badge" }, { key: "color-badge-text", label: "Text badge" }] as item (item.key)}
              <div class="color-picker-item">
                <input
                  type="color"
                  id={item.key}
                  bind:value={localSettings[item.key]}
                  title={item.label}
                />
                <span class="color-label">{item.label}</span>
              </div>
            {/each}
          </div>

          <div class="reset-colors-wrapper">
            <button
              class="reset-colors-btn"
              onclick={() => {
                for (const key of Object.keys(defaultColors)) {
                  localSettings[key] = defaultColors[key];
                }
                localSettings = { ...localSettings };
              }}
            >
              Reset colours to defaults
            </button>
          </div>
        </div>

        <!-- Loaded Addons Section -->
        <div class="settings-section addon-section">
          <details class="addon-details">
            <summary class="addon-summary">
              <span class="summary-label">
                Loaded Addons
                <span class="addon-count-badge">
                  {addons.length}
                </span>
              </span>
              <span class="summary-chevron">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
                  <path
                    d="M9 18l6-6-6-6"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  />
                </svg>
              </span>
            </summary>

            <p class="section-description">
              These addons are currently loaded and available for
              searching/retrieving album and song information:
            </p>

            {#if addonsLoading}
              <p class="addon-loading">Loading addons…</p>
            {:else if addonsError}
              <p class="addon-error">Error: {addonsError}</p>
            {:else if addons.length === 0}
              <p class="addon-empty">No addons loaded.</p>
            {:else}
              <div class="addon-list">
                {#each addons as addon (addon.id)}
                  <div class="addon-item">
                    <div class="addon-header">
                      <span class="addon-name">{addon.name}</span>
                      <span class="addon-id">({addon.id})</span>
                      {#if addon.version}
                        <span class="addon-version"
                          >{formatAddonVersion(addon.version)}</span
                        >
                      {/if}
                    </div>
                    {#if addon.description}
                      <div class="addon-description">
                        {addon.description}
                      </div>
                    {/if}
                    {#if addon.github}
                      <div class="addon-links">
                        <a
                          href={addon.github}
                          target="_blank"
                          rel="noopener noreferrer">{addon.github}</a
                        >
                      </div>
                    {/if}
                    <div class="addon-details-grid">
                      <div class="addon-methods">
                        <strong>Supported methods</strong>
                        <ul>
                          {#if addon.methods && addon.methods.length}
                            {#each addon.methods as method (method)}
                              <li>{method}</li>
                            {/each}
                          {:else}
                            <li class="none">None</li>
                          {/if}
                        </ul>
                      </div>
                      <div class="addon-env">
                        <strong>Environment variables</strong>
                        <ul>
                          {#if addon.required_env_vars && addon.required_env_vars.length}
                            {#each addon.required_env_vars as env (env)}
                              <li>
                                <code>{env}</code>
                              </li>
                            {/each}
                          {:else}
                            <li class="none">None</li>
                          {/if}
                        </ul>
                      </div>
                    </div>
                  </div>
                {/each}
              </div>
            {/if}
          </details>
        </div>
      </div>

      <!-- Footer -->
      <div class="settings-modal-footer">
        <button class="cancel-btn" onclick={handleCancel}>Cancel</button>
        <button class="save-btn" onclick={handleSave}>Save Settings</button>
      </div>
    </div>
  </div>
{/if}

<style>
  .settings-modal-overlay {
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
    background: rgba(0, 0, 0, 0.7);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 10000;
    animation: fadeIn 0.2s ease;
    backdrop-filter: blur(3px);
    overflow: hidden;
  }

  .settings-modal {
    background: white;
    border-radius: 12px;
    width: 90%;
    max-width: 700px;
    max-height: 85vh;
    display: flex;
    flex-direction: column;
    animation: scaleIn 0.2s ease;
    box-shadow: 0 10px 40px rgba(0, 0, 0, 0.3);
    overflow: hidden;
  }

  .settings-modal-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 16px 24px;
    border-bottom: 1px solid #eee;
    background: #fafafa;
    flex-shrink: 0;
  }

  .settings-modal-header h2 {
    margin: 0;
    font-size: 20px;
    font-weight: 600;
    color: #333;
  }

  .close-btn {
    background: none;
    border: none;
    cursor: pointer;
    padding: 8px;
    color: #666;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 6px;
    transition: all 0.2s;
    flex-shrink: 0;
  }

  .close-btn:hover {
    background: rgba(0, 0, 0, 0.1);
    color: var(--color-primary);
  }

  .settings-content {
    flex: 1;
    overflow-y: auto;
    padding: 24px;
    padding-right: 20px;
  }

  /* Custom scrollbar for webkit browsers */
  .settings-content::-webkit-scrollbar {
    width: 8px;
  }

  .settings-content::-webkit-scrollbar-track {
    background: #f1f1f1;
    border-radius: 4px;
  }

  .settings-content::-webkit-scrollbar-thumb {
    background: #ccc;
    border-radius: 4px;
  }

  .settings-content::-webkit-scrollbar-thumb:hover {
    background: #999;
  }

  .settings-section {
    margin-bottom: 32px;
    width: 100%;
    box-sizing: border-box;
  }

  .settings-section h3 {
    margin: 0 0 16px 0;
    font-size: 16px;
    font-weight: 600;
    color: var(--color-primary);
    border-bottom: 1px solid #eee;
    padding-bottom: 8px;
  }

  /* Collapsible settings sections (Hold Durations, Uploads). */
  .settings-collapsible > summary {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding-bottom: 8px;
    border-bottom: 1px solid #eee;
    cursor: pointer;
    list-style: none;
    user-select: none;
  }

  .settings-collapsible > summary::-webkit-details-marker {
    display: none;
  }

  .settings-collapsible > summary::marker {
    content: "";
  }

  .settings-collapsible > summary h3 {
    flex: 1;
    margin: 0;
    padding: 0;
    border-bottom: none;
  }

  .settings-collapsible[open] > summary {
    margin-bottom: 16px;
  }

  .settings-collapsible[open] > summary .summary-chevron {
    transform: rotate(90deg);
  }

  .section-description {
    margin: 0 0 16px 0;
    font-size: 13px;
    color: #666;
    line-height: 1.5;
  }

  .setting-item {
    margin-bottom: 16px;
  }

  .checkbox-label {
    display: flex;
    align-items: center;
    gap: 8px;
    cursor: pointer;
    font-weight: 500;
    color: #333;
  }

  .checkbox-label input[type="checkbox"] {
    width: 16px;
    height: 16px;
    cursor: pointer;
    accent-color: var(--color-primary);
    flex-shrink: 0;
  }

  .setting-description {
    margin: 4px 0 0 24px;
    font-size: 12px;
    color: #888;
  }

  .select-label {
    display: block;
    margin-bottom: 6px;
    font-weight: 500;
    color: #333;
  }

  .setting-select {
    width: 100%;
    max-width: 360px;
    padding: 7px 10px;
    border: 1px solid #e0e0e0;
    border-radius: 4px;
    background: #fff;
    color: #333;
    font-size: 13px;
    cursor: pointer;
  }

  .setting-select:focus {
    outline: none;
    border-color: var(--color-primary);
    box-shadow: 0 0 0 2px var(--color-primary-transparent);
  }

  .duration-input-row {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .setting-number {
    width: 120px;
    padding: 7px 10px;
    border: 1px solid #e0e0e0;
    border-radius: 4px;
    background: #fff;
    color: #333;
    font-size: 13px;
  }

  .setting-number:focus {
    outline: none;
    border-color: var(--color-primary);
    box-shadow: 0 0 0 2px var(--color-primary-transparent);
  }

  .duration-input-row span {
    font-size: 13px;
    color: #888;
  }

  .scheme-input-group {
    margin-bottom: 16px;
    width: 100%;
    box-sizing: border-box;
  }

  .scheme-input {
    width: 100%;
    padding: 10px 12px;
    border: 1px solid #ddd;
    border-radius: 6px;
    font-size: 14px;
    font-family: monospace;
    box-sizing: border-box;
    max-width: 100%;
  }

  .scheme-input:focus {
    outline: none;
    border-color: var(--color-primary);
  }

  .variable-buttons {
    margin-bottom: 16px;
    width: 100%;
    box-sizing: border-box;
  }

  .variable-buttons strong {
    display: block;
    font-size: 12px;
    color: #666;
    margin-bottom: 8px;
  }

  .variable-tags {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    width: 100%;
  }

  .variable-tag {
    background: transparent;
    border: 1px solid var(--color-primary);
    color: var(--color-primary);
    padding: 6px 12px;
    border-radius: 4px;
    font-size: 12px;
    font-family: monospace;
    cursor: pointer;
    transition: all 0.2s;
    white-space: nowrap;
  }

  .variable-tag:hover {
    background: var(--color-primary-transparent);
  }

  .example-preview {
    background: #f5f5f5;
    padding: 12px;
    border-radius: 6px;
    font-size: 13px;
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    width: 100%;
    box-sizing: border-box;
  }

  .example-preview strong {
    color: #666;
    flex-shrink: 0;
  }

  .example-preview code {
    background: white;
    padding: 4px 8px;
    border-radius: 4px;
    font-family: monospace;
    word-break: break-all;
    max-width: 100%;
  }

  .preview-scheme {
    color: var(--color-primary);
    flex: 1;
    min-width: 0;
  }

  .preview-result {
    color: var(--color-primary);
    flex: 1;
    min-width: 0;
  }

  .example-arrow {
    color: var(--color-primary);
    font-weight: bold;
    flex-shrink: 0;
  }

  .note {
    margin-top: 12px;
    padding: 8px 12px;
    background: #fff3e0;
    border-left: 3px solid var(--color-primary);
    font-size: 12px;
    color: #555;
    width: 100%;
    box-sizing: border-box;
  }

  .settings-modal-footer {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 12px;
    padding: 16px 24px;
    border-top: 1px solid #eee;
    background: #fafafa;
    flex-shrink: 0;
  }

  .cancel-btn {
    background: transparent;
    border: 1px solid #ddd;
    padding: 8px 24px;
    border-radius: 6px;
    font-size: 14px;
    color: #666;
    cursor: pointer;
    transition: all 0.2s;
  }

  .cancel-btn:hover {
    background: #f0f0f0;
    border-color: var(--color-primary);
    color: var(--color-primary);
  }

  .save-btn {
    background: var(--color-primary);
    border: none;
    padding: 8px 24px;
    border-radius: 6px;
    font-size: 14px;
    color: white;
    cursor: pointer;
    transition: all 0.2s;
  }

  .save-btn:hover {
    background: var(--color-primary-focus);
    transform: translateY(-1px);
  }

  @keyframes fadeIn {
    from {
      opacity: 0;
    }
    to {
      opacity: 1;
    }
  }

  @keyframes scaleIn {
    from {
      transform: scale(0.95);
      opacity: 0;
    }
    to {
      transform: scale(1);
      opacity: 1;
    }
  }

  .addon-section {
    margin-bottom: 20px;
  }

  .addon-details summary {
    list-style: none;
  }
  .addon-details summary::-webkit-details-marker {
    display: none;
  }
  .addon-details summary::marker {
    content: "";
  }

  .addon-summary {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 8px 12px;
    background: #f5f5f5;
    border-radius: 6px;
    cursor: pointer;
    user-select: none;
    transition:
      background 0.2s,
      border-color 0.2s;
    border: 1px solid transparent;
  }

  .addon-summary:hover {
    background: #ececec;
    border-color: #ddd;
  }

  .summary-label {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 15px;
    font-weight: 600;
    color: #333;
  }

  .addon-count-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--color-primary);
    color: white;
    font-size: 12px;
    font-weight: 700;
    border-radius: 20px;
    padding: 0 8px;
    min-width: 20px;
    height: 20px;
    line-height: 20px;
  }

  .summary-chevron {
    display: flex;
    align-items: center;
    color: #888;
    transition: transform 0.25s ease;
  }

  .addon-details[open] .summary-chevron {
    transform: rotate(90deg);
  }

  .addon-loading,
  .addon-error,
  .addon-empty {
    font-size: 14px;
    color: #666;
    padding: 12px 0 4px 0;
  }
  .addon-error {
    color: #d32f2f;
  }

  .addon-list {
    display: flex;
    flex-direction: column;
    gap: 12px;
    margin-top: 12px;
  }

  .addon-item {
    background: #fafafa;
    border-radius: 8px;
    padding: 14px 16px;
    border-left: 3px solid var(--color-primary);
    transition: background 0.2s;
  }

  .addon-item:hover {
    background: #f0f0f0;
  }

  .addon-header {
    display: flex;
    align-items: baseline;
    gap: 8px;
    flex-wrap: wrap;
    margin-bottom: 4px;
  }

  .addon-name {
    font-weight: 600;
    font-size: 15px;
    color: #333;
  }

  .addon-id {
    font-size: 12px;
    color: #888;
    font-family: monospace;
  }

  .addon-version {
    font-size: 11px;
    font-weight: 600;
    color: var(--color-primary);
    background: var(--color-primary-transparent);
    border-radius: 10px;
    padding: 1px 7px;
    line-height: 1.5;
  }

  .addon-description {
    font-size: 13px;
    color: #555;
    margin: 4px 0 10px 0;
    line-height: 1.4;
  }

  .addon-links {
    font-size: 13px;
    margin: -4px 0 10px 0;
  }

  .addon-links a {
    color: var(--color-primary);
    text-decoration: none;
    overflow-wrap: anywhere;
  }

  .addon-links a:hover {
    text-decoration: underline;
  }

  .addon-details-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 16px 24px;
    font-size: 13px;
    color: #555;
  }

  .addon-details-grid strong {
    display: block;
    font-weight: 600;
    color: #333;
    margin-bottom: 4px;
    font-size: 12px;
    text-transform: uppercase;
    letter-spacing: 0.3px;
  }

  .addon-details-grid ul {
    margin: 0;
    padding: 0 0 0 18px;
    list-style-type: disc;
  }

  .addon-details-grid li {
    line-height: 1.6;
  }

  .addon-details-grid li.none {
    list-style: none;
    margin-left: -18px;
    color: #999;
    font-style: italic;
  }

  .addon-details-grid code {
    background: #f0f0f0;
    padding: 0 4px;
    border-radius: 3px;
    font-size: 12px;
    color: var(--color-primary);
    font-family: monospace;
  }

  .field-checkboxes {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin: 8px 0 12px;
  }

  .field-checkbox-label {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    color: #333;
    cursor: pointer;
    user-select: none;
    padding: 2px 0;
  }

  .field-checkbox-label input[type="checkbox"] {
    accent-color: var(--color-primary);
    width: 14px;
    height: 14px;
    cursor: pointer;
  }

  .color-picker-grid {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 16px;
    margin: 12px 0 16px 0;
  }

  .color-picker-item {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
  }

  .color-picker-item input[type="color"] {
    width: 48px;
    height: 48px;
    border: none;
    padding: 0;
    background: none;
    cursor: pointer;
    transition: box-shadow 0.2s;
    outline: none;
  }

  .color-picker-item .color-label {
    font-size: 12px;
    color: #666;
    text-align: center;
    line-height: 1.3;
    max-width: 80px;
  }

  .reset-colors-wrapper {
    display: flex;
    justify-content: center;
    margin-top: 8px;
  }

  .reset-colors-btn {
    background: var(--color-primary);
    color: white;
    border: none;
    padding: 6px 24px;
    border-radius: 6px;
    font-size: 13px;
    cursor: pointer;
  }

  .reset-colors-btn:hover {
    background: var(--color-primary-focus);
  }

  /* Dark mode */
  :global(body.dark) .settings-modal {
    background: #2d2d2d;
  }

  :global(body.dark) .settings-modal-header {
    background: #383838;
    border-color: #444;
  }

  :global(body.dark) .settings-modal-header h2 {
    color: #e0e0e0;
  }

  :global(body.dark) .close-btn {
    color: #aaa;
  }

  :global(body.dark) .close-btn:hover {
    background: rgba(255, 255, 255, 0.1);
    color: var(--color-primary-dark);
  }

  :global(body.dark) .settings-section h3 {
    color: var(--color-primary-dark);
    border-color: #444;
  }

  :global(body.dark) .settings-collapsible > summary {
    border-color: #444;
  }

  :global(body.dark) .section-description,
  :global(body.dark) .setting-description,
  :global(body.dark) .variable-buttons strong {
    color: #aaa;
  }

  :global(body.dark) .checkbox-label {
    color: #e0e0e0;
  }

  :global(body.dark) .select-label {
    color: #e0e0e0;
  }

  :global(body.dark) .setting-select {
    background: #3d3d3d;
    border-color: #555;
    color: #e0e0e0;
  }

  :global(body.dark) .setting-number {
    background: #3d3d3d;
    border-color: #555;
    color: #e0e0e0;
  }

  :global(body.dark) .duration-input-row span {
    color: #aaa;
  }

  :global(body.dark) .scheme-input {
    background: #3d3d3d;
    border-color: #555;
    color: #e0e0e0;
  }

  :global(body.dark) .example-preview {
    background: #383838;
    color: #e0e0e0;
  }

  :global(body.dark) .example-preview code {
    background: #2d2d2d;
    color: var(--color-primary-dark);
  }

  :global(body.dark) .example-preview strong {
    color: #aaa;
  }

  :global(body.dark) .preview-result {
    color: #6fcf97;
  }

  :global(body.dark) .note {
    background: #3d3d3d;
    color: #b0b0b0;
  }

  :global(body.dark) .settings-modal-footer {
    background: #383838;
    border-color: #444;
  }

  :global(body.dark) .cancel-btn {
    border-color: #555;
    color: #aaa;
  }

  :global(body.dark) .cancel-btn:hover {
    background: #444;
    border-color: var(--color-primary-dark);
    color: var(--color-primary-dark);
  }

  :global(body.dark) .settings-content::-webkit-scrollbar-track {
    background: #383838;
  }

  :global(body.dark) .settings-content::-webkit-scrollbar-thumb {
    background: #555;
  }

  :global(body.dark) .settings-content::-webkit-scrollbar-thumb:hover {
    background: #666;
  }

  :global(body.dark) .addon-summary {
    background: #3d3d3d;
    border-color: transparent;
  }
  :global(body.dark) .addon-summary:hover {
    background: #484848;
    border-color: #555;
  }
  :global(body.dark) .summary-label {
    color: #e0e0e0;
  }
  :global(body.dark) .addon-count-badge {
    background: var(--color-primary-dark);
    color: #1e1e1e;
  }
  :global(body.dark) .summary-chevron {
    color: #aaa;
  }
  :global(body.dark) .addon-item {
    background: #383838;
    border-left-color: var(--color-primary-dark);
  }
  :global(body.dark) .addon-item:hover {
    background: #404040;
  }
  :global(body.dark) .addon-name {
    color: #e0e0e0;
  }
  :global(body.dark) .addon-id {
    color: #aaa;
  }
  :global(body.dark) .addon-version {
    color: var(--color-primary-dark);
    background: var(--color-primary-transparent-dark);
  }
  :global(body.dark) .addon-description {
    color: #ccc;
  }
  :global(body.dark) .addon-links a {
    color: var(--color-primary-dark);
  }
  :global(body.dark) .addon-details-grid {
    color: #ccc;
  }
  :global(body.dark) .addon-details-grid strong {
    color: #ddd;
  }
  :global(body.dark) .addon-details-grid code {
    background: #444;
    color: var(--color-primary-dark);
  }
  :global(body.dark) .addon-details-grid li.none {
    color: #888;
  }
  :global(body.dark) .addon-loading,
  :global(body.dark) .addon-empty {
    color: #aaa;
  }
  :global(body.dark) .addon-error {
    color: #ef9a9a;
  }
  :global(body.dark) .field-checkbox-label {
    color: #e0e0e0;
  }
  :global(body.dark) .color-picker-item .color-label {
    color: #bbb;
  }

  :global(body.dark) .variable-tag {
    border-color: var(--color-primary-dark);
    color: var(--color-primary-dark);
  }

  :global(body.dark) .variable-tag:hover {
    background: var(--color-primary-transparent-dark);
  }

  :global(body.dark) .save-btn {
    background: var(--color-primary-dark);
    color: #1e1e1e;
  }

  :global(body.dark) .save-btn:hover {
    background: var(--color-primary-dark-focus);
  }

  :global(body.dark) .reset-colors-btn {
    background: var(--color-primary-dark);
    color: #1e1e1e;
  }
  :global(body.dark) .reset-colors-btn:hover {
    background: var(--color-primary-dark-focus);
  }
</style>

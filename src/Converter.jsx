import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AE_VERSIONS,
  HEADER_READ_BYTES,
  applyPatch,
  describeHeader,
  outputName,
  planConversion,
  readHeader,
  versionName,
} from './aepConvert.js';
import { sfx } from './sfx.js';

const canPickWithHandle = typeof window !== 'undefined' && 'showOpenFilePicker' in window;

function formatSize(bytes) {
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(bytes >= 10485760 ? 0 : 1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function defaultTarget(header) {
  if (header.kind === 'aep') {
    const lower = [...AE_VERSIONS].reverse().find((version) => version.major < header.major);
    return (lower || AE_VERSIONS.find((version) => version.major === header.major) || AE_VERSIONS[0]).major;
  }
  const matches = AE_VERSIONS.filter((version) => version.major < 26);
  return (matches[matches.length - 1] || AE_VERSIONS[0]).major;
}

export default function Converter() {
  const inputRef = useRef(null);
  const [over, setOver] = useState(false);
  const [file, setFile] = useState(null);
  const [handle, setHandle] = useState(null);
  const [header, setHeader] = useState(null);
  const [target, setTarget] = useState(AE_VERSIONS[AE_VERSIONS.length - 2].major);
  const [overwrite, setOverwrite] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);

  useEffect(
    () => () => {
      if (result?.url) URL.revokeObjectURL(result.url);
    },
    [result],
  );

  const plan = useMemo(() => (header?.kind ? planConversion(header, target) : null), [header, target]);

  async function loadFile(chosen, chosenHandle = null) {
    setError(null);
    setResult(null);
    setFile(null);
    setHeader(null);
    setHandle(null);
    if (!chosen) return;
    if (!/\.(aep|ffx)$/i.test(chosen.name)) {
      setError('Pick an After Effects project (.aep) or animation preset (.ffx).');
      sfx('error');
      return;
    }
    try {
      const head = new Uint8Array(await chosen.slice(0, HEADER_READ_BYTES).arrayBuffer());
      const parsed = readHeader(head);
      if (!parsed.kind) {
        setError(
          parsed.reason === 'not_ae'
            ? 'That file does not look like an After Effects project or preset.'
            : 'We could not find the version information in that file. It may be damaged or from a very unusual version.',
        );
        sfx('error');
        return;
      }
      setFile(chosen);
      setHandle(chosenHandle);
      setHeader(parsed);
      setTarget(defaultTarget(parsed));
      sfx('drop');
    } catch {
      setError('We could not read that file.');
      sfx('error');
    }
  }

  async function browse() {
    if (canPickWithHandle) {
      try {
        const [picked] = await window.showOpenFilePicker({
          multiple: false,
          types: [{ description: 'After Effects files', accept: { 'application/octet-stream': ['.aep', '.ffx'] } }],
        });
        await loadFile(await picked.getFile(), picked);
        return;
      } catch (pickerError) {
        if (pickerError?.name === 'AbortError') return;
        // Fall through to the normal file input if the picker is blocked.
      }
    }
    inputRef.current?.click();
  }

  async function onDrop(event) {
    event.preventDefault();
    setOver(false);
    const item = event.dataTransfer?.items?.[0];
    let pickedHandle = null;
    if (item?.getAsFileSystemHandle) {
      try {
        const candidate = await item.getAsFileSystemHandle();
        if (candidate?.kind === 'file') pickedHandle = candidate;
      } catch {
        pickedHandle = null;
      }
    }
    const dropped = pickedHandle ? await pickedHandle.getFile() : event.dataTransfer?.files?.[0];
    await loadFile(dropped, pickedHandle);
  }

  async function convert() {
    if (!file || !header || !plan || plan.action !== 'patch') return;
    setBusy(true);
    setError(null);
    sfx('start');
    try {
      const head = new Uint8Array(await file.slice(0, HEADER_READ_BYTES).arrayBuffer());
      const patched = applyPatch(head, header, target);
      const blob = new Blob([patched, file.slice(head.length)], { type: 'application/octet-stream' });
      const name = outputName(file.name, target, overwrite);

      let savedInPlace = false;
      if (overwrite && handle?.createWritable) {
        try {
          const permission = await handle.requestPermission?.({ mode: 'readwrite' });
          if (permission === 'granted' || permission === undefined) {
            const writable = await handle.createWritable();
            await writable.write(blob);
            await writable.close();
            savedInPlace = true;
          }
        } catch {
          savedInPlace = false;
        }
      }

      const url = URL.createObjectURL(blob);
      if (!savedInPlace) {
        const link = document.createElement('a');
        link.href = url;
        link.download = name;
        document.body.appendChild(link);
        link.click();
        link.remove();
      }
      setResult({ url, name, savedInPlace, size: blob.size, target });
      sfx('success');
    } catch {
      setError('Something went wrong while writing the file. Your original was not changed.');
      sfx('error');
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    setFile(null);
    setHeader(null);
    setHandle(null);
    setResult(null);
    setError(null);
  }

  const copyName = file ? outputName(file.name, target, false) : '';

  return (
    <div className="console console--convert">
      <div className="console__inner">
        <div className="console__bar" aria-hidden="true">
          <div className="console__dots">
            <span />
            <span />
            <span />
          </div>
          <p className="console__path">sinxy://convert</p>
          <p className="console__id">TOOL_02 / EXPERIMENTAL</p>
        </div>

        <div className="console__body convert">
          <div className="convert__notice" role="note">
            <strong>How this works.</strong> It rewrites the version label inside your file. It does <em>not</em> rebuild the
            project for the older version, so anything newer than your target can be dropped or stop the file opening. For a
            guaranteed result, open the file in After Effects and use <b>File → Save a Copy As</b>. Always keep your original.
          </div>

          <div className="field-head">
            <span className="convert__label">01 / Pick a project or preset</span>
          </div>

          {!file ? (
            <div
              className={`dropzone ${over ? 'is-over' : ''}`}
              onDragOver={(event) => {
                event.preventDefault();
                setOver(true);
              }}
              onDragLeave={() => setOver(false)}
              onDrop={onDrop}
            >
              <div className="dropzone__icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 16V4m0 0 4 4m-4-4L8 8" />
                  <path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" />
                </svg>
              </div>
              <p className="dropzone__title">Drop a .aep or .ffx file here</p>
              <p className="dropzone__sub">Your file never leaves your computer. It is read and changed right in your browser.</p>
              <button type="button" className="ghost-btn" onClick={browse}>
                Browse files
              </button>
              <input
                ref={inputRef}
                type="file"
                accept=".aep,.ffx"
                hidden
                onChange={(event) => {
                  loadFile(event.target.files?.[0] || null);
                  event.target.value = '';
                }}
              />
            </div>
          ) : (
            <div className="file-chip">
              <div className="file-chip__icon" aria-hidden="true">
                {header.kind === 'aep' ? 'AEP' : 'FFX'}
              </div>
              <div className="file-chip__text">
                <strong title={file.name}>{file.name}</strong>
                <span>
                  {header.kind === 'aep' ? 'Project' : 'Animation preset'} · {formatSize(file.size)}
                </span>
                <span className="file-chip__ver">Detected: {describeHeader(header)}</span>
              </div>
              <button type="button" className="ghost-btn ghost-btn--small" onClick={reset} disabled={busy}>
                Change file
              </button>
            </div>
          )}

          {error ? (
            <p className="convert__error" role="alert">
              {error}
            </p>
          ) : null}

          {file && header ? (
            <>
              <div className="field-head">
                <span className="convert__label">02 / Which version do you need?</span>
              </div>
              <div className="version-grid" role="radiogroup" aria-label="Target After Effects version">
                {AE_VERSIONS.map((version) => {
                  const active = version.major === target;
                  return (
                    <button
                      key={version.major}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      className={`version-btn ${active ? 'is-active' : ''}`}
                      data-sfx="select"
                      onClick={() => {
                        setTarget(version.major);
                        setResult(null);
                      }}
                      disabled={busy}
                    >
                      <span className="version-btn__year">{version.name.replace('CC ', '')}</span>
                      <span className="version-btn__sub">{version.name.startsWith('CC') ? 'CC' : `v${version.major}`}</span>
                    </button>
                  );
                })}
              </div>

              {plan ? (
                <div className={`plan plan--${plan.action}`} role="status">
                  <strong>{plan.title}</strong>
                  {plan.text ? <p>{plan.text}</p> : null}
                  {plan.warnings.length ? (
                    <ul>
                      {plan.warnings.map((warning) => (
                        <li key={warning}>{warning}</li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              ) : null}

              <div className="field-head">
                <span className="convert__label">03 / What happens to the original?</span>
              </div>
              <div className="save-choice" role="radiogroup" aria-label="Save options">
                <button
                  type="button"
                  role="radio"
                  aria-checked={!overwrite}
                  className={`save-card ${!overwrite ? 'is-active' : ''}`}
                  data-sfx="select"
                  onClick={() => setOverwrite(false)}
                  disabled={busy}
                >
                  <strong>Keep the original</strong>
                  <span>Saves a copy named {copyName}</span>
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={overwrite}
                  className={`save-card ${overwrite ? 'is-active' : ''}`}
                  data-sfx="select"
                  onClick={() => setOverwrite(true)}
                  disabled={busy}
                >
                  <strong>Overwrite the original</strong>
                  <span>
                    {handle?.createWritable
                      ? 'Writes straight over the file you picked.'
                      : 'Downloads with the same name. Choose “Replace” when your browser asks.'}
                  </span>
                </button>
              </div>

              <div className="convert__actions">
                <button
                  type="button"
                  className="cta"
                  onClick={convert}
                  disabled={busy || !plan || plan.action !== 'patch'}
                >
                  {busy ? 'Converting…' : plan?.action === 'patch' ? `Convert to ${AE_VERSIONS.find((v) => v.major === target)?.name}` : 'Nothing to convert'}
                </button>
                <p className="convert__fine">Nothing is uploaded. Large files are fine.</p>
              </div>
            </>
          ) : null}

          {result ? (
            <div className="result-card" role="status">
              <strong>
                {result.savedInPlace ? 'Done. Your original file was overwritten.' : 'Done. Your file was saved.'}
              </strong>
              <p>
                {result.name} · {formatSize(result.size)} · labelled for {versionName(result.target)}
              </p>
              {!result.savedInPlace ? (
                <a className="ghost-btn" href={result.url} download={result.name}>
                  Download again
                </a>
              ) : null}
              <p className="result-card__fine">Try opening it in After Effects. If it complains, go back to your original and use Save a Copy As.</p>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

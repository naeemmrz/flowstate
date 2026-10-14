import { useState } from 'react'
import { Logo } from './Logo'
import { APP_VERSION, checkForUpdates, RELEASES_URL, REPO_URL, type UpdateCheck } from './version'

/**
 * About page. In-app installation of updates would need the Tauri updater plugin and a signing
 * key (not configured), so "Download" opens the release page where the installers live.
 */
export function AboutView() {
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<UpdateCheck | null>(null)
  const check = async () => {
    setBusy(true)
    setResult(await checkForUpdates())
    setBusy(false)
  }
  return (
    <div className="fs-about">
      <Logo size={128} />
      <h2>FlowState</h2>
      <p>
        Version <strong data-testid="app-version">{APP_VERSION}</strong>
      </p>
      <p>
        A modern, open-access tool for analysing and visualising flow cytometry data, from
        conventional fluorescence to mass cytometry: gating, compensation, statistics, figures,
        dimensionality reduction, clustering and QC. Runs on Windows, macOS and Linux, and in the
        browser; your data stay on your computer.
      </p>
      <h3>Credits</h3>
      <p>
        Created by <strong>Naeem Abdul Ghafoor</strong> (TRIG lab, University of Oxford).
      </p>
      <p>
        Source code and releases:{' '}
        <a href={REPO_URL} target="_blank" rel="noreferrer">
          github.com/naeemmrz/flowstate
        </a>
      </p>
      <h3>Updates</h3>
      <div className="fs-about-update">
        <button type="button" onClick={() => void check()} disabled={busy}>
          {busy ? 'Checking…' : 'Check for updates'}
        </button>
        {result?.state === 'current' && (
          <span>You are up to date (latest is {result.latest}).</span>
        )}
        {result?.state === 'available' && (
          <span>
            Version {result.latest} is available.{' '}
            <a href={result.url} target="_blank" rel="noreferrer">
              Download
            </a>
          </span>
        )}
        {result?.state === 'unavailable' && (
          <span>
            Cannot check: {result.reason}{' '}
            <a href={RELEASES_URL} target="_blank" rel="noreferrer">
              Open releases page
            </a>
          </span>
        )}
      </div>
      <h3>Built on</h3>
      <ul>
        <li>Rust, WebAssembly and Tauri for the engine and desktop shell</li>
        <li>React, Vite, Zustand and Tailwind for the interface</li>
        <li>FCS 2.0–3.1, FlowJo .wsp and Gating-ML formats, read for interoperability</li>
      </ul>
    </div>
  )
}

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
      <h1>FlowState</h1>
      <p>
        Version <strong data-testid="app-version">{APP_VERSION}</strong>
      </p>
      <p>
        Fast, lightweight cytometry analysis. Go from FCS files to figures in one window:
        compensate, transform, gate, cluster and compare groups, from conventional fluorescence to
        mass cytometry. Every step is undoable and reproducible. Runs as a desktop app on Windows
        and macOS, and in the browser.
      </p>
      <h2>Intended use</h2>
      <p data-testid="about-ruo">
        <strong>For research use only (RUO).</strong> FlowState is not a medical device and is not
        intended for diagnosis, treatment decisions or any other clinical use.
      </p>
      <h2>Licence</h2>
      <p data-testid="about-licence">
        FlowState is free software: you can redistribute it and/or modify it under the terms of the
        GNU General Public License, version 3. It comes with no warranty.{' '}
        <a href={`${REPO_URL}/blob/main/LICENSE`} target="_blank" rel="noreferrer">
          Read the licence
        </a>
      </p>
      <h2>Credits</h2>
      <p>
        Created by <strong>Naeem Abdul Ghafoor</strong> (TRIG lab, University of Oxford).
      </p>
      <p>
        Source code and releases:{' '}
        <a href={REPO_URL} target="_blank" rel="noreferrer">
          github.com/naeemmrz/flowstate
        </a>
      </p>
      <h2>Problems and ideas</h2>
      <p>
        Something not working, a file that does not open, or a number that differs from another
        program?{' '}
        <a href={`${REPO_URL}/issues`} target="_blank" rel="noreferrer" data-testid="about-issues">
          Report it on GitHub
        </a>
        , with the version above. Leave out anything that could identify a patient or donor.
      </p>
      <h2>Citing</h2>
      <p data-testid="about-cite">
        Abdul Ghafoor, N. <em>FlowState: flow and mass cytometry analysis</em> (version{' '}
        {APP_VERSION}). University of Oxford. {REPO_URL.replace('https://', '')}
      </p>
      <h2>Updates</h2>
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
            {result.reason}{' '}
            <a href={RELEASES_URL} target="_blank" rel="noreferrer">
              Open releases page
            </a>
          </span>
        )}
      </div>
      <h2>Built on</h2>
      <ul>
        <li>Rust, WebAssembly and Tauri for the engine and desktop shell</li>
        <li>React, Vite, Zustand and Tailwind for the interface</li>
        <li>FCS 2.0–3.1, FlowJo .wsp and Gating-ML formats, read for interoperability</li>
      </ul>
    </div>
  )
}

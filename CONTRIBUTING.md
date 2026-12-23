# Contributing

Bug reports, questions and suggestions are welcome as
[issues](https://github.com/naeemmrz/flowstate/issues).

## Reporting a problem

A report that can be acted on says:

- the FlowState version (About page) and whether it is the desktop app or the browser build, and
  on which operating system and browser;
- what you did, what you expected and what happened instead, with a screenshot if it is something
  you can see;
- for a file that does not open or gives numbers you do not expect: the instrument and acquisition
  software that wrote it, and the message shown. If you can share the file, or a small one that
  shows the same problem, attach it.

**Do not attach data that could identify a patient or donor.** FCS files often carry names, dates
and identifiers in their keywords (Workspace › Inspector › Keywords shows them).

Numbers that differ from another program (FlowJo, FlowKit, flowCore, the instrument's software)
are worth reporting even when small: say which population and statistic, and both values.
[Known issues](docs/engineering/known-issues.md) lists the differences already understood.

## Changing the code

Set up the toolchain as the README describes under *Development*. Work on a branch from `dev`;
`main` holds released versions.

Before opening a pull request, run:

```bash
scripts/verify-local.sh                # formatting, lint, type checks, unit tests, web build
pnpm --filter @flowstate/e2e test      # browser tests
```

There is no hosted CI: these checks run on your machine.

- A change to the engine (anything under `crates/`) that alters a number needs a test that pins
  the new value against a reference (FlowKit, flowCore, the FCS standard or the paper the
  algorithm comes from). `docs/engineering/correctness-traps.md` lists mistakes that are easy to
  make.
- Every edit a user makes goes through a command in `packages/state`, so that it can be undone.
- Text in the app is written for people who use a cytometer, not for programmers.
- The engine must give identical results natively and as WebAssembly; platform maths functions are
  not called directly (see the architecture notes).

Contributions are accepted under the project's licence, GPL-3.0-only.

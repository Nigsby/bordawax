# bordawax

A personal Top 100 Albums archive and listening log published at **[bordawax.com](https://bordawax.com/)**.

## Overview

`bordawax` is built as a lightweight, Git-backed static site so the archive stays fast, portable, and easy to curate over time without heavy server infrastructure. Changes pushed to `main` automatically deploy via Cloudflare Workers Static Assets.

## Repository Structure

- `index.html` — Current entry point and starter layout for the Top 100 Albums archive.
- `wrangler.jsonc` — Cloudflare Worker configuration defining static asset serving (`assets.directory`).
- `README.md` — Project overview, workflow notes, and deployment details.

## Local Workflow

This repository uses a personal SSH alias (`github-personal`) to keep personal commits and credentials separate from work accounts:
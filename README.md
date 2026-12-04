# Relink to Local Components

A Figma plugin that reconnects instances to the components that live in your current file.

Merging two design files, or bringing screens over from another file, leaves their instances linked to the original file's library. If your file already has the same components (same names and variants), this plugin relinks every instance to its local match in one click, so the merged file runs on one component set.

## What it does

- **Finds external instances**: instances linked to a library, to another file, or to a deleted component.
- **Matches by name and variant values**: the component set name plus every variant value. The order of the properties doesn't matter.
- **Scan before applying**: a report shows what will be relinked and what has no local match. Clicking an item takes you to that layer.
- **Handles nested instances**, including instance swaps, in several passes.
- **Leaves anything unclear untouched**: instances with no local match, or with more than one, are listed in the report.
- **Works on any scope**: the selection, the current page, or pages you choose.

## Install (development)

1. Download or clone this repo.
2. In the Figma desktop app: **Plugins → Development → Import plugin from manifest…**
3. Select `manifest.json`.

## Usage

1. Choose the scope: selection, current page, or specific pages.
2. Run **Scan** and review the report.
3. Run **Apply**. Undo anything with ⌘Z / Ctrl+Z.

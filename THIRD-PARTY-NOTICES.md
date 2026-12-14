# Third-party notices

CostGoblin itself is licensed under **AGPL-3.0-only**. This file covers
third-party material redistributed in this repository — chiefly vendor logos
embedded in the desktop app's setup screen and on the project website.

Two separate things are recorded below, and they are independent of each other:

- **Copyright** in the artwork — governs whether the file may be copied and
  redistributed, which is what this repository does.
- **Trademark** in the mark — governs whether it may be used to refer to the
  vendor's product. A logo can be free of copyright and still be an enforced
  trademark; several below are exactly that.

## Trademark statement

All product names, logos, and brands are property of their respective owners.
They are used here **nominatively** — solely to identify the third-party
services CostGoblin reads billing data from, and the operating systems it runs
on. Their use does not imply any affiliation with, sponsorship by, or
endorsement from those owners.

Each mark is reproduced unaltered apart from the vendor's own published
reverse-colour treatment for dark backgrounds, where one exists.

---

## Cloud provider marks

Used on the setup screen (`packages/ui/src/views/setup-aws.tsx`,
`setup-gcp.tsx` and `setup-focus-folder.tsx`) and in the website's integration
cards (`docs/index.html`).

### Amazon Web Services

- **Artwork:** © Amazon Web Services, Inc. Licensed under the
  **Apache License, Version 2.0**.
- **Source:** <https://commons.wikimedia.org/wiki/File:Amazon_Web_Services_Logo.svg>
- **Licence text:** <https://www.apache.org/licenses/LICENSE-2.0>
- **Changes made:** the smile device is extracted from the full lockup and
  reproduced without the wordmark; no path data is altered.
- **Trademark:** "Amazon Web Services" and the AWS logo are trademarks of
  Amazon.com, Inc. or its affiliates. Note that Apache-2.0 §6 expressly does
  **not** grant trademark rights; use here rests on nominative use, not on the
  licence.

### Google Cloud

- **Artwork:** below the threshold of originality, therefore not protected by
  copyright (`PD-textlogo`).
- **Source:** <https://commons.wikimedia.org/wiki/File:Google_Cloud_logo.svg>
- **Changes made:** the cloud device is extracted from the full lockup and
  reproduced without the wordmark; no path data is altered.
- **Trademark:** "Google Cloud" and the Google Cloud logo are trademarks of
  Google LLC.

### Microsoft Azure

- **Artwork:** below the threshold of originality, therefore not protected by
  copyright (`PD-textlogo`).
- **Source:** <https://commons.wikimedia.org/wiki/File:Microsoft_Azure.svg>
- **Changes made:** none; gradient identifiers are namespaced to avoid
  collisions when inlined alongside other SVGs.
- **Trademark:** "Microsoft" and "Azure" are trademarks of the Microsoft group
  of companies.

---

## Operating system marks

Used in the website's download section (`docs/index.html`).

### Tux (Linux)

- **Artwork:** created by **Larry Ewing** using **The GIMP**, with later
  contributions by Simon Budig and Garrett LeSage.
- **Permission:** "The copyright holder of this file allows anyone to use it
  for any purpose, provided that the copyright holder is properly attributed."
  Garrett LeSage's contributions are released under CC0 1.0.
- **Attribution (required):** Larry Ewing (lewing@isc.tamu.edu) and The GIMP.
- **Source:** <https://commons.wikimedia.org/wiki/File:Tux.svg>
- **File:** `docs/assets/tux.svg`
- **Changes made:** none.
- **Trademark:** "Linux" is a registered trademark of Linus Torvalds.

### Apple / macOS

- **Artwork:** monochrome glyph from **Simple Icons**, released under
  **CC0 1.0 Universal**. <https://github.com/simple-icons/simple-icons>
- **Trademark:** "Apple", the Apple logo, and "macOS" are trademarks of Apple
  Inc. Rendered in white, consistent with Apple's requirement that the mark
  appear in solid black or white only.

### Microsoft Windows

- **Artwork:** monochrome glyph from **Simple Icons**, released under
  **CC0 1.0 Universal**. <https://github.com/simple-icons/simple-icons>
- **Trademark:** "Microsoft" and "Windows" are trademarks of the Microsoft
  group of companies.

---

## Reporting a problem

If you own one of these marks and object to its use here, open an issue at
<https://github.com/etiennechabert/cost-goblin/issues> and it will be removed
promptly.

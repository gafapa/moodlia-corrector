# Chrome Web Store submission kit — MoodlIA Corrector 0.2.14

Prepared 3 December 2026. This is a local submission candidate, not a store-approved release. GitHub publication is separate from store submission.

## Files to upload and copy

| Dashboard field | File |
| --- | --- |
| Extension package | `release/moodlia-corrector-0.2.14.zip` — upload this archive, not the entire submission-kit archive |
| Default name, summary, description | `marketplace/listings/en.json` |
| Localized listing text | `marketplace/listings/{es,fr,de,pt_BR,it,gl,ca}.json` |
| Store icon | `extension/icons/icon-128.png` (128 × 128 PNG) |
| Required promotional image | `marketplace/assets/promo-small-0.2.14.png` (440 × 280 RGB PNG) |
| Optional marquee | `marketplace/assets/promo-marquee-0.2.14.png` (1400 × 560 RGB PNG) |
| Default screenshots | `marketplace/screenshots/en-01-correction.png` and `en-02-settings.png` (1280 × 800 RGB PNG) |
| Spanish/German screenshots | Corresponding `es-*.png` / `de-*.png` files; other listing locales may use the English images |
| Privacy practices and permissions | `marketplace/dashboard-fields.md` |
| Public privacy-policy content | `marketplace/privacy-policy.md` or `privacy-policy.html` |
| Private review access and steps | `marketplace/reviewer-instructions.md` |
| Release notes | `CHANGELOG.md`, entry 0.2.14 |

The `release/moodlia-corrector-publishing-page-0.2.14.zip` archive also includes the English `index.html` copy page: extract it before opening the page. The downloadable submission-kit ZIP groups these files under `upload`, `listings`, `images` and `documents`. Its `SHA256SUMS.txt` records every included file. Do not upload the kit itself as an extension.

## Listing correction after Yellow Argon rejection

The provider-brand enumeration and, after a second Yellow Argon rejection,
the file-format acronym list (PDF, DOCX, ODT, XLSX, ODS, PPTX, ODP) have been
removed from all eight localized listings and their generator. A third
Yellow Argon rejection (0.2.12, 2 December 2026) flagged the same list written
in plain words (Spanish: "documentos, hojas de cálculo, presentaciones, texto,
código fuente e imágenes"), so the description no longer lists file kinds at
all: it says the extension reads the submitted files and the assignment's
reference material. `validate-store-materials.mjs` rejects both lists. Use the current `marketplace/listings/*.json`
files when updating store metadata. Older submission archives and extracted
copy pages may retain the rejected text; do not reuse their descriptions.

Replace the full description for each configured dashboard locale, including
Catalan and Italian, and read it back before requesting review. The dashboard
values must be updated separately from local files and extension ZIP uploads.
This metadata correction does not change extension code or establish store
approval. Keep detailed provider compatibility information in project
documentation rather than repeating provider-brand or file-format lists in the store listing.

The official [violation guide](https://developer.chrome.com/docs/webstore/troubleshooting/#keyword-stuffing) identifies Yellow Argon as keyword stuffing. The [spam FAQ](https://developer.chrome.com/docs/webstore/program-policies/spam-faq/#keyword-spam) limits supported-brand lists to five; this listing uses generic provider wording instead. These checks address the recorded issue, not all possible review decisions.

## Publisher steps

1. Sign in at https://chrome.google.com/webstore/devconsole with the intended publisher account. Complete any registration, contact verification or account-security requirements shown there. This task does not access or change that account.
2. Create the item or update the existing item, and upload the extension ZIP from `upload`.
3. Copy the English listing fields, category Education, and verified homepage/support URLs from `dashboard-fields.md`. Add the seven optional localized listings. Product UI supports all eight locales independently of which store listings you add.
4. Upload the icon, small promotional image and two matching screenshots. The marquee is optional. The old unversioned promotional images in the repository depict an earlier concept and are deliberately excluded from this kit.
5. Use https://moodlia.com/privacy/corrector.html as the extension-specific privacy URL. Its public content was verified against the website project source on 24 October 2026. The general /privacy page remains available and links to both extension policies. Review the policy against the actual submitted behavior, and update its content without changing its permanent URL if behavior changes.
6. Complete Privacy practices using `dashboard-fields.md`. Declare handled content/personal data and the session API key; explain direct selected-provider transfer, broad required HTTPS access, optional HTTP host grants and HTTP encryption limits honestly. Confirm the dashboard certifications only after checking they match your publisher's practice.
7. Fill the private reviewer instructions with a dedicated, reachable non-production Moodle teacher account and a usable AI endpoint/model or restricted review key. Keep those services available through review. No hosted review environment or credentials are provisioned by this kit, and no secrets should be committed or placed in public descriptions.
8. Choose visibility, countries and any dashboard-specific settings, then submit for review. Review acceptance, timing and later publication remain controlled by Google and the publisher.

## Dashboard status

Checked on 3 December 2026 in the developer dashboard of item
`lppkkhjfjpjkaaacbjhillopodeekekf` (publisher `gallego.top`):

- Published: 0.2.8. In review: package 0.2.14 (`moodlia-corrector-0.2.14.zip`),
  submitted on 3 December 2026 with "publish automatically when it passes
  review" left on. Status: pending review.
- Package 0.2.12 was submitted on 2 December 2026 and rejected the same day as
  Yellow Argon (keyword spam) for the plain-word list of file kinds in the
  Spanish description, then resubmitted with the corrected listing. That review
  was cancelled on 3 December 2026 to replace the package with 0.2.14; 0.2.13
  was never uploaded.
- Store listing: the descriptions for English (default), German, Catalan,
  Spanish, French, Italian and Brazilian Portuguese were replaced with the
  corrected text of `marketplace/listings/*.json`, saved as draft and read back
  after a page reload. The English localized and global screenshots, the Spanish
  and German localized screenshots and both promotional images were uploaded from the
  0.2.12 kit; the 0.2.14 files are byte-identical, so they were kept. Catalan, French, Italian and Brazilian Portuguese use the
  global screenshots. The store has no Galician listing; `gl.json` is used only
  by the copy page.
- Privacy: website content, personally identifiable information and
  authentication information are declared, with the three certifications, as
  `dashboard-fields.md` asks.

### Editing the dashboard from automation

Chrome does not let extensions script `chrome.google.com/webstore`, so browser
extensions (including Claude in Chrome) can open the dashboard but cannot read
or change it. Two approaches work:

- Start the installed Chrome with a separate profile and a debugging port
  (`chrome.exe --user-data-dir=<profile> --remote-debugging-port=<port>`), let
  the publisher sign in by hand, then attach a CDP client such as
  `agent-browser connect <port>`. Google refuses sign-in in Chrome for Testing
  and in browsers launched by automation, so do not sign in there.
- Drive the publisher's normal Chrome window through operating-system
  accessibility (for example Orca computer use). Material dropdowns, such as the
  listing language, do not open with background accessibility clicks.

On Windows, command-line arguments pass through the ANSI code page and corrupt
characters such as „ “ ” ’. Insert descriptions with a script that carries the
text as ASCII JSON escapes (for example `document.execCommand('insertText', …)`
in the focused textarea) and read every field back after saving.

## Localization and evidence

The interface uses English, Spanish, French, German, Portuguese, Italian, Galician and Catalan. Browser language is the default; Advanced settings provide a saved override. Reload Moodle pages after changing it. Portuguese browser variants use the Brazilian catalog. Unsupported locales fall back to English. Provider-level technical errors without a catalog entry retain their original diagnostic text. User-authored criteria, Moodle content, filenames and generated feedback are not machine-translated by the interface.

Screenshots show the actual unpacked extension running on a clearly labeled fictional Moodle-compatible grading fixture. They are not synthetic drawings of extension controls, a production Moodle qualification or student data. The fixture and capture workflow are reproducible with `npm run test:locales`. Capture metadata and file sizes are validated before bundling. The brand-only promotional graphics are generated from the existing extension icon, with no invented UI or model claims.

## Verified public URLs

On 24 October 2026, direct requests returned HTTP 200 for:

- https://moodlia.com/apps/corrector/
- https://moodlia.com/privacy/corrector.html
- https://github.com/gafapa/moodlia-corrector/issues

Both extension-specific policies returned HTTP 200 and matched the website source byte for byte on 24 October 2026. Privacy review and private test credentials remain publisher responsibilities.

## Official references

- [Store listing fields](https://developer.chrome.com/docs/webstore/cws-dashboard-listing)
- [Required image dimensions and screenshots](https://developer.chrome.com/docs/webstore/images)
- [User data and secure handling](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq)
- [Limited Use policy](https://developer.chrome.com/docs/webstore/program-policies/limited-use)

## Rebuild

Run `npm ci`, `npm run check`, `npm run test:browser`, `npm run test:locales`, `node scripts/generate-store-assets.mjs`, `node scripts/generate-store-listings.mjs`, `npm run package`, then `node scripts/package-store-kit.mjs` and `node scripts/generate-submission-page.mjs`. The latter refreshes generated copies and creates the English `index.html` copy-and-download page. If a managed file has publisher edits, it stops before writing: back up and reconcile that file first. Run `node scripts/validate-store-materials.mjs --artifacts` after generation to compare all eight listing sources with the kit, extracted folder and embedded page data. Install the pinned Playwright Chromium first if unavailable. Tests use isolated temporary profiles and fictional data, not the user's open Moodle session.

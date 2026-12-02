# MoodlIA Corrector privacy policy

Effective date: 20 October 2026. Version covered: 0.2.12. Last reviewed: 2 December 2026.

## Scope and contact

This policy describes the MoodlIA Corrector browser extension, maintained by the independent MoodlIA project. Contact: contact@moodlia.com. It supplements the website privacy policy. MoodlIA is not affiliated with Moodle HQ.

## What the extension processes

When you activate the extension on a Moodle assignment grading page, it reads the page context needed to assist grading: assignment instructions and references, submission text, supported attachments, rubric or marking-guide criteria, numeric grading controls and feedback fields. Student or course identifiers may be visible in the local panel. Teacher criteria can be saved by course, assignment, student and attempt. Course and assignment criteria are also kept as a default for the same Moodle installation and copied into the next course or assignment opened there until you change them; student and attempt criteria are never copied. Additional files are included when selected by the teacher.

The extension distinguishes assignment references from student submissions. PDF, DOCX, ODT, XLSX, ODS, PPTX and ODP files are read locally using bundled libraries: their text is extracted and their pages are rendered into images on your computer. PDF pages and, by default, the pages of the other formats that show images, tables, formulas or drawings (every page if you choose so in Options) are sent as images, with the page text, as part of the evidence sent to the AI endpoint when you request a correction. Spreadsheet cell comments (without their authors) and presentation speaker notes are sent as text. Hidden document text, text drawn so that it cannot be seen, and document file-name fields are left out. Rendered pages are kept only in the extension’s memory for up to 30 minutes, so that correcting the same file again does not render it again; they are not written to disk. By default the student’s name, as Moodle shows it, is replaced with [Student] in the text and covered on page images before anything is sent to the AI endpoint; this can be turned off in Options. Names inside photos and scanned images are not detected. Unsupported formats are marked and skipped. This does not mean a student submission has been assessed successfully.

## AI processing and recipients

When you request a correction, or when you turn on “Correct when moving to the next student” and move to a student who has not been corrected yet, relevant assignment and submission evidence and teacher criteria are sent directly from the extension to the AI endpoint you selected. Available choices include Ollama, LM Studio, llama.cpp, LocalAI, vLLM and other OpenAI-compatible services. Refreshing models or testing a connection contacts that endpoint; the connection test uses fictional data.

MoodlIA does not run an intermediary AI service and does not receive student work, teacher criteria or API keys. Requests omit selected structured identity fields and original attachment filenames. A filename is included only when your own teacher criteria mention it, so the AI can locate that file. Text and documents can themselves contain personal information. The extension does not guarantee anonymization. Select a provider approved by your institution and only process work you are authorized to use. Provider logging, retention, training and other processing are governed by that provider's terms and your institutional agreement, not by MoodlIA.

Initial Moodle downloads use the authenticated HTTPS Moodle session already available in the browser. ZIP archives are downloaded when the correction panel shows them, so their file list can be displayed; the list and the files stay in the browser until you request a correction, and only the files you leave checked are sent. Downloaded ZIP archives and assignment reference files are also kept only in the extension’s memory for up to 10 minutes, so that listing an archive and then correcting it, or correcting the next student of the same assignment, does not download them again; they are not written to disk. Signed HTTPS file-storage redirects may be followed. Moodle cookies are omitted when a download leaves the original Moodle origin. Moodle passwords are not read or stored by the extension.

## Local storage and security

Saved non-secret preferences include provider addresses and models, chosen interface language, the document page-image setting, the automatic next-student correction setting, the side panel width, the usual reading speed of each model (used to estimate waits), remembered Moodle installations and teacher criteria. They are stored in local extension storage, not synchronized through a MoodlIA account. API keys are stored in Chrome session storage, can be deleted from Advanced settings, and are cleared on provider/destination changes. Keys are not sent to Moodle. A key is sent only to the configured AI endpoint when needed for its API.

Remote API mode requires HTTPS. Configurable local-server modes allow HTTP, including an explicitly permitted server on a local network. HTTP is unencrypted and can expose submitted work and keys to network observers. Loopback HTTP stays on the device; LAN HTTP does not. Use HTTPS for sensitive network traffic. The extension displays this warning in settings and may request access to the chosen HTTP host. Extension-only request-header rules make supported local APIs accessible without changing operating-system or server configuration; unrelated website requests are unaffected.

## Retention, control and grading

Saved preferences and teacher criteria remain until changed, cleared in their scope, or the extension's local data is removed. Removing a site from automatic activation does not delete its teacher criteria or revoke separate network permissions. You can clear individual criteria, remove the session key, edit the endpoint, remove remembered activation or uninstall the extension. Diagnostic information is local; it is not sent to a MoodlIA analytics service.

Generated suggestions and manually added files are page-specific. Page/student changes reset correction state. AI output may fill editable Moodle grade and feedback fields, including automatically for the next student when you turn that option on, but the extension never submits or saves the Moodle grading form. The teacher must review the result and decide whether to save it. Moodle's retention of saved grades is controlled by the institution.

## Data-use commitments

MoodlIA does not sell extension data, use it for advertising, profile users, or provide it for unrelated human review. Data is used only for the user-facing correction functionality described above. MoodlIA Corrector's use and transfer of information adheres to the Chrome Web Store User Data Policy, including its Limited Use requirements. No remotely hosted JavaScript or WebAssembly is downloaded or executed; executable code, extraction libraries and translations are bundled with the extension.

For questions or data requests about MoodlIA's own processing, contact contact@moodlia.com. For student records held by Moodle or an AI provider, contact the institution or relevant provider.

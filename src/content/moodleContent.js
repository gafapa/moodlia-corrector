(async () => {
if (document.getElementById("mca-side-panel-host")) return;
await MoodliaCorrectorI18n.init();
if (document.getElementById("mca-side-panel-host")) return;
const MOODLE_ASSIGNMENT_PATH = '/mod/assign/';
const MOODLE_GRADER_PATH = '/mod/assign/view.php';
const PANEL_WIDTH = 420;
// On wide screens the teacher can drag the panel's edge between these widths.
const PANEL_MIN_WIDTH = 360;
const PANEL_MAX_WIDTH = 560;
const PANEL_WIDTH_STORAGE_KEY = 'mca.panelWidth';
// Below 1280 px the panel covers Moodle instead of narrowing it; below 900 px it fills the screen.
const PANEL_OVERLAY_QUERY = '(max-width: 1279px)';
const FLOATING_BUTTON_ID = 'mca-floating-button-host';
const PANEL_ID = 'mca-side-panel-host';
const PAGE_STYLE_ID = 'mca-page-layout-style';
const APP_INFO = {
  id: 'moodle-correction-assistant',
  name: 'MoodlIA Corrector',
  version: '0.2.14',
};
const ICON_SVG = `
  <svg viewBox="0 0 128 128" aria-hidden="true" focusable="false">
    <defs>
      <linearGradient id="mca-icon-gradient" x1="18" y1="14" x2="110" y2="114" gradientUnits="userSpaceOnUse">
        <stop offset="0" stop-color="#2453a6"/>
        <stop offset="1" stop-color="#0f8b6f"/>
      </linearGradient>
    </defs>
    <rect width="128" height="128" rx="28" fill="url(#mca-icon-gradient)"/>
    <path d="M36 32h38c7.7 0 14 6.3 14 14v8H72c-12.2 0-22 9.8-22 22v20H36c-7.7 0-14-6.3-14-14V46c0-7.7 6.3-14 14-14Z" fill="#fff"/>
    <path d="M38 51h30" stroke="#2453a6" stroke-width="7" stroke-linecap="round"/>
    <path d="M38 67h20" stroke="#2453a6" stroke-width="7" stroke-linecap="round"/>
    <path d="M76 88 62 74l8-8 6 6 20-22 9 8-29 30Z" fill="#0f8b6f"/>
  </svg>
`;

let currentAssignmentData = null;
let currentCorrection = null;
let originalPageStyles = null;
let aiRuntimeStatus = null;
let aiStatusRevision = 0;
let gradingPageRevision = 0;
let panelRefreshTimer = null;
let savedInstructionsReady = Promise.resolve();
let instructionsController = null;

const isSupportedGraderPage = (url) =>
  url.pathname.endsWith(MOODLE_GRADER_PATH) && url.searchParams.get('action') === 'grader';

const isSupportedGraderUrl = (url = window.location.href) => {
  try {
    const currentUrl = new URL(url);
    return (
      currentUrl.protocol === 'https:' &&
      isSupportedGraderPage(currentUrl)
    );
  } catch {
    return false;
  }
};

const getVisibleText = (element) => {
  if (!element) {
    return '';
  }

  return String(element.innerText ?? element.textContent ?? '').replace(/\s+/g, ' ').trim();
};

// Preserve document structure and code indentation; compact label extraction
// above is intentionally separate from evidence extraction.
// layoutIndependent reads content that Moodle hides with CSS, such as the
// complete online text behind the grader's 140-character summary.
const getStructuredText = (element, { layoutIndependent = false } = {}) => {
  if (!element) return '';
  if (!layoutIndependent && element.ownerDocument?.defaultView && element.isConnected && typeof element.innerText === 'string') {
    return element.innerText.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ');
  }
  const copy = element.cloneNode(true);
  copy.querySelectorAll('script, style, noscript, [hidden], [aria-hidden="true"], .expandsummaryicon').forEach(node => node.remove());
  copy.querySelectorAll('br').forEach(node => node.replaceWith('\n'));
  copy.querySelectorAll('td, th').forEach(node => node.after('\t'));
  copy.querySelectorAll('p, div, pre, li, tr, h1, h2, h3, h4, h5, h6, blockquote').forEach(node => {
    node.before('\n'); node.after('\n');
  });
  return String(copy.textContent || '').replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ')
    .replace(/\n{3,}/g, '\n\n').replace(/^(?:[ \t]*\n)+/, '').replace(/(?:\n[ \t]*)+$/, '');
};

const onlineSubmissionSelectors = ['.assignsubmission_onlinetext', '[class*="assignsubmission_onlinetext"]', '[id*="assignsubmission_onlinetext"]', '.submissiontext'];
// Students write the online text and submission comments. Classes and links inside them
// must never be read as the assignment statement or as files the teacher should download.
const studentAuthoredSelector = [...onlineSubmissionSelectors, '[class*="assignsubmission_comments"]', '.comment-area',
  '[data-region="submission-text"]', '.attempthistory'].join(', ');
const isStudentAuthored = (element) => Boolean(element?.closest?.(studentAuthoredSelector));
const findTeacherControl = (selector) => [...document.querySelectorAll(selector)].find(element => !isStudentAuthored(element)) || null;
// Moodle's grader renders online text in summary mode: a visible summary
// shortened to 140 characters and the complete text in a CSS-hidden
// `.hidefull.full_assignsubmission_onlinetext_<id>` box. Read the complete box
// whenever it exists, independent of whether the teacher expanded it.
// A collapsed grading panel hides every container, so a second pass accepts
// hidden containers rather than silently sending no online text.
const getOnlineSubmissionContent = () => findOnlineSubmissionContent(true) || findOnlineSubmissionContent(false);
const onlineWrapperSelector = '[class*="summary_assignsubmission_onlinetext_"], [class*="full_assignsubmission_onlinetext_"]';
const findOnlineSubmissionContent = (requireVisible) => {
  for (const element of document.querySelectorAll(onlineSubmissionSelectors.join(', '))) {
    if (element.closest('.attempthistory') || requireVisible && !element.getClientRects().length) continue;
    if (!requireVisible && element.closest('[hidden], [aria-hidden="true"]')) continue;
    // A student can write lookalike wrappers inside their text. Only the outer Moodle
    // wrapper (and its full-text sibling) defines the submission boundary.
    if (element.parentElement?.closest(onlineWrapperSelector)) continue;
    const full = element.matches('[class*="full_assignsubmission_onlinetext"]') ? element
      : [...element.querySelectorAll('[class*="full_assignsubmission_onlinetext"]')]
        .find(node => !node.parentElement?.closest(onlineWrapperSelector));
    if (full) return { root: full, complete: true };
    if (/\b(?:summary|full)_assignsubmission_onlinetext/.test(element.className)) {
      const id = element.className.match(/\bsummary_assignsubmission_onlinetext_(\d+)\b/)?.[1];
      const sibling = [...(element.parentElement?.children || [])].find(node => id && node.classList.contains(`full_assignsubmission_onlinetext_${id}`));
      if (sibling) return { root: sibling, complete: true };
    }
    if (getStructuredText(element, { layoutIndependent: !requireVisible }).trim() || element.querySelector('img[src]')) return { root: element, complete: !requireVisible };
  }
  return null;
};

const extractOnlineSubmissionImages = () => {
  const files = [];
  let omitted = 0;
  const seen = new Set();
  const content = getOnlineSubmissionContent();
  // Moodle's summary/full wrapper suffix is the assign_submission id used in file URLs.
  // Without that server-rendered boundary, an image link cannot prove which submission owns it.
  const submissionId = content?.root.className?.match(/\b(?:full|summary)_assignsubmission_onlinetext_(\d+)\b/)?.[1];
  for (const image of content?.root.querySelectorAll('img[src]') || []) {
    // The complete box is hidden by Moodle, so visibility only applies to inline content.
    if (image.closest('.expandsummaryicon') || image.classList.contains('icon')) continue;
    if (image.closest('[hidden], [aria-hidden="true"]')) continue;
    if (!content.complete && !image.getClientRects().length) continue;
    let url;
    try { url = new URL(image.getAttribute('src'), location.href); } catch { omitted++; continue; }
    // Only the online-text file area: other same-origin URLs could be files the
    // teacher can open but the student did not submit.
    const filePath = /\/pluginfile\.php$/i.test(url.pathname) ? url.searchParams.get('file') || '' : url.pathname.replace(/^.*?\/pluginfile\.php/i, '');
    if (!submissionId || url.protocol !== 'https:' || url.origin !== location.origin || !isMoodleFileAreaUrl(url, 'assignsubmission_onlinetext') ||
        !new RegExp(`^/\\d+/assignsubmission_onlinetext/submission_onlinetext/${submissionId}/`, 'i').test(filePath)) { omitted++; continue; }
    url.hash = '';
    url.searchParams.delete('forcedownload');
    if (seen.has(url.href)) continue;
    seen.add(url.href);
    let originalName;
    try { originalName = decodeURIComponent(url.pathname.split('/').pop()); } catch { originalName = url.pathname.split('/').pop(); }
    files.push({ id: `online-image-${files.length + 1}`, name: `online-image-${files.length + 1}${getFileExtension(originalName)}`,
      originalName, url: url.href, source: 'online-text-image', submissionId });
  }
  return { files, omitted };
};

const findFirstText = (selectors) => {
  for (const selector of selectors) {
    const element = findTeacherControl(selector);
    const text = getVisibleText(element);
    if (text) {
      return text;
    }
  }
  return '';
};

const getFieldRows = (root = document) => {
  const rows = [
    ...root.querySelectorAll('tr, .generaltable .r0, .generaltable .r1, .form-group, .fitem'),
  ];

  return rows
    .filter(row => !isStudentAuthored(row))
    .map((row) => {
      const cells = [...row.querySelectorAll('th, td, label, .fitemtitle, .felement')];
      if (cells.length < 2) {
        return null;
      }

      const label = getVisibleText(cells[0]).replace(/:$/, '');
      const value = getVisibleText(cells.slice(1).find((cell) => getVisibleText(cell)) || cells[1]);

      return label && value ? { label, value } : null;
    })
    .filter(Boolean);
};

const getFirstMatchingFieldValue = (patterns) => {
  const fields = getFieldRows();
  const field = fields.find((item) => patterns.some((pattern) => pattern.test(item.label)));
  return field?.value || '';
};

const extractStudentName = () => {
  return (
    getFirstMatchingFieldValue([/student/i, /alumno/i, /alumna/i, /participante/i]) ||
    findFirstText([
      '[data-region="user-info"]',
      '.useridentity',
      '.fullname',
      '.submissionuser',
      '.grader-grading-panel .user',
    ])
  );
};

const extractCourseName = () => {
  const breadcrumbItems = [...document.querySelectorAll('.breadcrumb-item, nav[aria-label*="breadcrumb" i] li')];
  const labels = breadcrumbItems.map((item) => getVisibleText(item)).filter(Boolean);

  if (labels.length >= 2) {
    return labels.at(-2);
  }

  return findFirstText(['.page-context-header .page-header-headings h1', '#page-navbar a']);
};

// Moodle serves submission files through pluginfile.php, either as a path or,
// without slash arguments, as the ?file= parameter.
const isMoodleFileAreaUrl = (url, component) => {
  if (!/\/pluginfile\.php(?:\/|$)/i.test(url.pathname)) return false;
  const path = /\/pluginfile\.php$/i.test(url.pathname) ? url.searchParams.get('file') || '' : url.pathname.replace(/^.*?\/pluginfile\.php/i, '');
  // Moodle file URLs are /pluginfile.php/<contextid>/<component>/<filearea>/...
  return new RegExp(`^/\\d+/${component}/`, 'i').test(path);
};

const extractSubmissionFiles = () => {
  const links = [
    ...document.querySelectorAll(
      '.assignsubmission_file a, .fileuploadsubmission a, a[href*="pluginfile.php"], a[href*="/assignsubmission_file/"]',
    ),
  ];

  const seen = new Set();
  return links
    .filter((link) => {
      // Plagiarism reports and portfolio buttons share Moodle's file rows; only
      // the submission file area itself is student evidence.
      let url;
      try { url = new URL(link.href); } catch { return false; }
      if (!isMoodleFileAreaUrl(url, 'assignsubmission_file')) return false;
      // A link written inside the online text, a comment or the statement could point to
      // another student's file; only file rows rendered by Moodle are this student's evidence.
      if (isStudentAuthored(link) || link.closest(assignmentDescriptionSelectors.join(', '))) return false;
      // Previous attempts are listed in Moodle's attempt history, not as current evidence.
      if (link.closest('.attempthistory')) return false;
      const key = new URL(link.href);
      key.hash = '';
      key.searchParams.delete('forcedownload');
      if (seen.has(key.href)) return false;
      seen.add(key.href);
      return true;
    })
    .map((link, index) => {
      const label = getVisibleText(link) || link.getAttribute('title') || '';
      let pathName;
      try { pathName = decodeURIComponent(new URL(link.href).pathname.split('/').pop()); } catch { pathName = ''; }
      const originalName = getFileExtension(label) ? label : pathName || label || 'File';
      const extension = getFileExtension(originalName);

      return {
        id: `submission-file-${index + 1}`,
        name: `submission-file-${index + 1}${extension}`,
        originalName,
        url: link.href,
      };
    }).concat(extractOnlineSubmissionImages().files.filter(file => !seen.has(file.url)));
};

const getFileExtension = (fileName) => {
  const cleanName = String(fileName || '').split('?')[0].trim();
  const match = cleanName.match(/(\.[a-z0-9]{1,8})$/i);
  return match ? match[1].toLowerCase() : '';
};


const extractOnlineText = () => {
  const content = getOnlineSubmissionContent();
  return getStructuredText(content?.root, { layoutIndependent: Boolean(content?.complete) });
};

const isSameOriginUrl = (url) => {
  try {
    return new URL(url).origin === location.origin;
  } catch {
    return false;
  }
};

const resolveDocumentUrl = (value, pageUrl) => {
  try { return new URL(value, pageUrl); } catch { return null; }
};

const extractAssignmentDescriptionLink = () => {
  const currentUrl = new URL(location.href);
  const links = [...document.querySelectorAll('[data-region="assignment-info"] a[href], .breadcrumb a[href], a[href]')];
  for (const link of links) {
    const url = resolveDocumentUrl(link.getAttribute('href'), currentUrl);
    if (!url || url.origin !== currentUrl.origin || !url.pathname.endsWith(MOODLE_GRADER_PATH) ||
        url.searchParams.get('id') !== currentUrl.searchParams.get('id') ||
        url.searchParams.has('userid') || url.searchParams.has('action') && url.searchParams.get('action') !== 'view') continue;
    return { label: getVisibleText(link) || link.getAttribute('title') || '', url: url.href };
  }
  currentUrl.search = `?id=${encodeURIComponent(currentUrl.searchParams.get('id') || '')}`;
  currentUrl.hash = '';
  return { label: '', url: currentUrl.href };
};

const cleanAssignmentTitle = (value = '') => String(value).replace(/^(?:Tarea|Tarefa|Assignment|Actividade)\s*:\s*/i, '').trim();

const extractAssignmentTitle = (doc = document, pageUrl = location.href) => {
  const currentUrl = new URL(pageUrl);
  for (const link of doc.querySelectorAll('[data-region="assignment-info"] a[href], .breadcrumb a[href], [data-region="grading-navigation"] a[href]')) {
    const url = resolveDocumentUrl(link.getAttribute('href'), pageUrl);
    if (url && url.origin === currentUrl.origin && url.pathname.endsWith(MOODLE_GRADER_PATH) &&
        url.searchParams.get('id') === currentUrl.searchParams.get('id') && !url.searchParams.has('userid') &&
        (!url.searchParams.has('action') || url.searchParams.get('action') === 'view')) {
      const title = cleanAssignmentTitle(getVisibleText(link));
      if (title) return title;
    }
  }
  const selectors = ['.activity-header h2', '.activity-header h1', '.page-header-headings h2', '#region-main .activityname'];
  if (currentUrl.searchParams.get('action') !== 'grader') selectors.push('#region-main h2', '.page-header-headings h1', 'h1');
  for (const selector of selectors) {
    const title = cleanAssignmentTitle(getVisibleText(doc.querySelector(selector)));
    if (title) return title;
  }
  return '';
};

const assignmentDescriptionSelectors = ['#intro', '.activity-description', '.intro', '[data-region="assignment-description"]', '.introattachments'];

const getAssignmentFileType = (extension) => ({
  '.odt': MoodliaCorrectorI18n.t('Documento de texto editable (ODT)'), '.docx': MoodliaCorrectorI18n.t('Documento de Word (DOCX)'), '.doc': MoodliaCorrectorI18n.t('Documento de Word (DOC)'),
  '.pdf': MoodliaCorrectorI18n.t('Documento PDF'), '.ods': MoodliaCorrectorI18n.t('Hoja de cálculo (ODS)'), '.xlsx': MoodliaCorrectorI18n.t('Hoja de cálculo (XLSX)'), '.xls': MoodliaCorrectorI18n.t('Hoja de cálculo (XLS)'),
  '.odp': MoodliaCorrectorI18n.t('Presentación (ODP)'), '.pptx': MoodliaCorrectorI18n.t('Presentación (PPTX)'), '.ppt': MoodliaCorrectorI18n.t('Presentación (PPT)'),
  '.zip': MoodliaCorrectorI18n.t('Archivo comprimido (ZIP)'), '.txt': MoodliaCorrectorI18n.t('Archivo de texto'), '.csv': MoodliaCorrectorI18n.t('Datos CSV'),
  '.png': MoodliaCorrectorI18n.t('Imagen PNG'), '.jpg': MoodliaCorrectorI18n.t('Imagen JPEG'), '.jpeg': MoodliaCorrectorI18n.t('Imagen JPEG'), '.webp': MoodliaCorrectorI18n.t('Imagen WebP'), '.gif': MoodliaCorrectorI18n.t('Imagen GIF'), '.svg': MoodliaCorrectorI18n.t('Imagen SVG'),
  '.mp4': MoodliaCorrectorI18n.t('Vídeo MP4'), '.mp3': MoodliaCorrectorI18n.t('Audio MP3'),
}[extension] || (MoodliaCorrectorAttachmentSupport.isText({ name: `file${extension}` }) ? MoodliaCorrectorI18n.t('Archivo de texto') : extension ? MoodliaCorrectorI18n.message`Archivo ${extension.slice(1).toUpperCase()}` : MoodliaCorrectorI18n.t('Archivo enlazado')));

// Links in the statement that are not files of this Moodle (web pages, a book on another site).
// They are never downloaded or sent; the panel lists them so the teacher knows they were left out.
const extractStatementLinks = (doc = document, pageUrl = location.href, files = []) => {
  const fileUrls = new Set(files.map((file) => { try { const url = new URL(file.url); url.hash = ''; url.searchParams.delete('forcedownload'); return url.href; } catch { return ''; } }));
  const seen = new Set();
  const links = [];
  for (const container of doc.querySelectorAll(assignmentDescriptionSelectors.join(', '))) {
    if (isStudentAuthored(container)) continue;
    for (const anchor of container.querySelectorAll('a[href]')) {
      if (isStudentAuthored(anchor)) continue;
      const url = resolveDocumentUrl(anchor.getAttribute('href'), pageUrl);
      if (!url || !['http:', 'https:'].includes(url.protocol)) continue;
      url.hash = '';
      const key = new URL(url);
      key.searchParams.delete('forcedownload');
      if (fileUrls.has(key.href) || seen.has(key.href)) continue;
      seen.add(key.href);
      links.push({ url: url.href, label: getVisibleText(anchor).slice(0, 120) });
      if (links.length >= 20) return links;
    }
  }
  return links;
};

const extractAssignmentFiles = (doc = document, pageUrl = location.href) => {
  const seen = new Set();
  const files = [];
  for (const container of doc.querySelectorAll(assignmentDescriptionSelectors.join(', '))) {
    if (isStudentAuthored(container)) continue;
    for (const element of container.querySelectorAll('a[href], img[src]')) {
      if (isStudentAuthored(element)) continue;
      const url = resolveDocumentUrl(element.getAttribute('href') || element.getAttribute('src'), pageUrl);
      // Only files Moodle serves from this site can be downloaded with the teacher's session.
      // Links to web pages, such as a book on another Moodle, are part of the statement text.
      if (!url || url.protocol !== 'https:' || url.origin !== new URL(pageUrl).origin || !/\/pluginfile\.php(?:\/|$)/i.test(url.pathname)) continue;
      let name;
      try { name = decodeURIComponent(url.pathname.split('/').pop() || ''); } catch { name = url.pathname.split('/').pop() || ''; }
      const extension = getFileExtension(name);
      const introFile = /\/pluginfile\.php\/[^/]+\/mod_assign\/intro(?:attachment)?\//i.test(url.pathname);
      const download = element.getAttribute('download');
      if (!introFile && !download && !MoodliaCorrectorAttachmentSupport.isText({ name }) && !/\.(odt|docx?|pdf|ods|xlsx?|odp|pptx?|zip|txt|csv|png|jpe?g|webp|gif|svg|mp4|mp3)$/i.test(extension)) continue;
      const key = new URL(url);
      key.hash = '';
      key.searchParams.delete('forcedownload');
      if (seen.has(key.href)) continue;
      seen.add(key.href);
      const label = getVisibleText(element) || element.getAttribute('alt') || element.getAttribute('title') || '';
      files.push({
        id: `assignment-file-${files.length + 1}`, name: download || name || label || MoodliaCorrectorI18n.t('Archivo del enunciado'),
        label, url: url.href, extension, typeDescription: getAssignmentFileType(extension),
        source: 'assignment-description', embedded: element.tagName === 'IMG', contentRead: false,
      });
    }
  }
  return files;
};

const createAssignmentFileList = (files = []) => {
  const list = document.createElement('ul');
  list.className = 'plain-list';
  list.dataset.assignmentFiles = 'true';
  if (!files.length) {
    const item = document.createElement('li');
    item.textContent = MoodliaCorrectorI18n.t('No se han detectado archivos en la descripción de la tarea.');
    list.appendChild(item);
  }
  for (const file of files) {
    const item = document.createElement('li');
    const link = document.createElement('a');
    link.href = file.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = file.name;
    const description = document.createElement('p');
    description.textContent = `${file.typeDescription}. ${file.embedded ? MoodliaCorrectorI18n.t('Imagen incluida en el enunciado.') : file.label || MoodliaCorrectorI18n.t('Archivo enlazado desde el enunciado.')}`;
    const state = document.createElement('p');
    state.className = 'hint';
    state.textContent = MoodliaCorrectorI18n.t('Material de referencia del enunciado, no trabajo del alumno. Su contenido se leerá al solicitar la corrección con IA, si el formato y el acceso son compatibles.');
    item.append(link, description, state);
    list.appendChild(item);
  }
  return list;
};

const extractDescriptionFromDocument = (doc) => {
  for (const selector of assignmentDescriptionSelectors) {
    for (const element of doc.querySelectorAll(selector)) {
      if (isStudentAuthored(element)) continue;
      const text = getStructuredText(element);
      if (text) return text;
    }
  }

  return '';
};

// The description page is the same for every student of an assignment: it is
// fetched once and reused while the grader stays on that assignment. Failed
// fetches are not kept, so the next extraction tries again.
let assignmentDescriptionCache = null;
let assignmentDescriptionPending = null;
const fetchAssignmentDescription = async (descriptionLink) => {
  if (!descriptionLink?.url || !isSameOriginUrl(descriptionLink.url)) {
    return null;
  }
  // Callers number and mark the files, so each extraction gets its own copies.
  const copy = ({ title, text, files, links = [] }) => ({ ...descriptionLink, title, text, files: files.map(file => ({ ...file })), links: links.map(link => ({ ...link })) });
  if (assignmentDescriptionCache?.url === descriptionLink.url) return copy(assignmentDescriptionCache.result);
  if (assignmentDescriptionPending?.url !== descriptionLink.url) {
    assignmentDescriptionPending = { url: descriptionLink.url, promise: fetchAssignmentDescriptionPage(descriptionLink) };
  }
  const pending = assignmentDescriptionPending;
  const result = await pending.promise;
  if (assignmentDescriptionPending === pending) assignmentDescriptionPending = null;
  if (result.error) return result;
  assignmentDescriptionCache = { url: descriptionLink.url, result };
  return copy(result);
};

const fetchAssignmentDescriptionPage = async (descriptionLink) => {

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(descriptionLink.url, {
      credentials: 'include',
      redirect: 'error',
      signal: controller.signal,
    });

    if (!response.ok) {
      return {
        ...descriptionLink,
        text: '',
        error: `HTTP ${response.status}`,
      };
    }

    const html = await response.text();
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const title = extractAssignmentTitle(doc, descriptionLink.url) || cleanAssignmentTitle(descriptionLink.label);

    return {
      ...descriptionLink,
      title,
      text: extractDescriptionFromDocument(doc),
      files: extractAssignmentFiles(doc, descriptionLink.url),
      links: extractStatementLinks(doc, descriptionLink.url, extractAssignmentFiles(doc, descriptionLink.url)),
    };
  } catch (error) {
    return {
      ...descriptionLink,
      text: '',
      error: error.message || String(error),
    };
  } finally { clearTimeout(timer); }
};

const getPageContext = () => ({
  title: document.title,
  url: location.href,
  language: document.documentElement.lang || document.documentElement.getAttribute('xml:lang') || navigator.language || '',
  detectedAsMoodleAssignment: location.pathname.includes(MOODLE_ASSIGNMENT_PATH),
});

const getInstructionContext = () => {
  const url = new URL(location.href);
  const basePath = url.pathname.slice(0, url.pathname.lastIndexOf('/mod/assign/'));
  let courseId = document.body.className.match(/\bcourse-(\d+)\b/)?.[1] || '';
  if (!courseId) {
    for (const link of document.querySelectorAll('a[href*="/course/view.php"]')) {
      try {
        const course = new URL(link.href);
        if (course.origin === url.origin && course.pathname === `${basePath}/course/view.php` && /^\d+$/.test(course.searchParams.get('id') || '')) {
          courseId = course.searchParams.get('id');
          break;
        }
      } catch { /* Ignore malformed course links. */ }
    }
  }
  return {
    site: `${url.origin}${basePath}`, courseId,
    assignmentId: url.searchParams.get('id') || '',
    userId: getGradedUserId(),
    attemptId: getGradedAttemptNumber(),
  };
};

// The grader loads its form through core_get_fragment, where the hidden
// `userid` input renders optional_param('userid', 0): it is "0" for every
// student. The Quickform marker `_qf__mod_assign_grade_form_<userid>` and the
// grader URL carry the real user.
const getGradedUserId = () => {
  for (const input of document.querySelectorAll('input[name^="_qf__mod_assign_grade_form_"]')) {
    if (isStudentAuthored(input)) continue;
    const id = input.name.match(/_(\d+)$/)?.[1];
    if (id && id !== '0') return id;
  }
  const fromUrl = new URL(location.href).searchParams.get('userid');
  if (/^[1-9]\d*$/.test(fromUrl || '')) return fromUrl;
  const fromInput = findTeacherControl('input[name="userid"]')?.value || '';
  return /^[1-9]\d*$/.test(fromInput) ? fromInput : '';
};

// Moodle uses attempt -1 for "the latest attempt". Resolve it to the real
// number, so a reopened attempt does not reuse the previous attempt's notes.
const getGradedAttemptNumber = () => {
  const candidates = [findTeacherControl('input[name="attemptnumber"]')?.value, new URL(location.href).searchParams.get('attemptnumber')];
  const explicit = candidates.find(value => /^\d+$/.test(value || ''));
  if (explicit) return explicit;
  const attempts = [...document.querySelectorAll('input[name="select-attemptnumber"]')]
    .filter(input => !isStudentAuthored(input))
    .map(input => Number(input.value)).filter(Number.isInteger);
  return attempts.length ? String(Math.max(...attempts)) : '0';
};

// This snapshot stays inside the extension; it is excluded from the AI prompt.
const getGradingContext = () => {
  const url = new URL(location.href);
  return JSON.stringify({
    revision: gradingPageRevision,
    page: `${url.origin}${url.pathname}`,
    assignment: url.searchParams.get('id'),
    user: url.searchParams.get('userid'),
    attempt: url.searchParams.get('attemptnumber'),
    formUser: getGradedUserId(),
    student: extractStudentName(),
    submission: extractSubmissionText(),
    files: extractSubmissionFiles().map((file) => file.url),
    maxScore: extractMaxScore(),
    rubric: extractRubric().map(({ id, levels }) => ({ id, levels: levels.map(({ id, value, text, score, index }) => ({ id, value, text, score, index })) })),
    guide: extractGradingGuide().map(({ id, maxScore }) => ({ id, maxScore })),
    scale: extractGradeScaleOptions(),
  });
};

const assertGradingContext = (expected) => {
  if (!expected || expected !== getGradingContext()) {
    throw Object.assign(new Error(MoodliaCorrectorI18n.t('El alumno, la tarea o la entrega han cambiado. Vuelve a extraer los datos y solicita otra corrección.')), { gradingContextChanged: true });
  }
};

const extractMaxScore = () => {
  const input = findGradeInput();
  if (!input) return null;
  const declared = input.getAttribute('max');
  if (declared?.trim() && Number.isFinite(Number(declared)) && Number(declared) >= 0) return Number(declared);
  const labels = [
    ...[...(input.labels || [])].map(getVisibleText),
    input.getAttribute('aria-label') || '',
    ...(input.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)
      .map((id) => getVisibleText(document.getElementById(id))),
  ];
  for (const label of labels) {
    const match = label.match(/(?:calificaci[oó]n|cualificaci[oó]n|grade|score|nota|puntuaci[oó]n)\s*(?:sobre|out\s+of|maximum|max\.?|m[aá]xima|\/)\s*[:(]?\s*(\d+(?:[.,]\d+)?)/i);
    if (match) return Number(match[1].replace(',', '.'));
  }
  // Moodle's "gradeoutof" label is translated ("Note sur 20", "Bewertung (von 100)",
  // "Qualificació sobre 10"...). A grade label with exactly one number states the maximum.
  for (const label of labels) {
    const numbers = label.match(/\d+(?:[.,]\d+)?/g) || [];
    if (numbers.length === 1) return Number(numbers[0].replace(',', '.'));
  }
  return null;
};

const gradingModeParts = (assignmentData) => {
  const labels = { 'simple-direct': MoodliaCorrectorI18n.t('Calificación directa simple'), rubric: MoodliaCorrectorI18n.t('Rúbrica'), 'grading-guide': MoodliaCorrectorI18n.t('Guía de evaluación') };
  const label = labels[assignmentData?.correctionMethod] || MoodliaCorrectorI18n.t('Método no detectado');
  if (assignmentData?.correctionMethod === 'grading-guide') {
    const criteria = (assignmentData.gradingGuide || []).filter(criterion => criterion.controls?.score && Number.isFinite(Number(criterion.maxScore)) && criterion.maxScore !== null);
    // A frozen guide (grade locked or overridden in the gradebook) has no score inputs.
    if (!criteria.length) return [label, MoodliaCorrectorI18n.t('las puntuaciones por criterio se introducen a mano')];
    return [label, MoodliaCorrectorI18n.message`sobre ${criteria.reduce((sum, criterion) => sum + Number(criterion.maxScore), 0)}`];
  }
  if (assignmentData?.gradingControls?.gradeScale) return [MoodliaCorrectorI18n.t('Escala'), MoodliaCorrectorI18n.message`${(assignmentData.gradeScaleOptions || []).length} valores`];
  if (assignmentData?.correctionMethod !== 'simple-direct') return [label];
  return [label, assignmentData.maxScore === null ? MoodliaCorrectorI18n.t('máximo no detectado') : MoodliaCorrectorI18n.message`sobre ${assignmentData.maxScore}`];
};
const describeGradingMode = (assignmentData) => {
  const [label, detail] = gradingModeParts(assignmentData);
  return detail ? MoodliaCorrectorI18n.message`Modo: ${label} · ${detail}` : MoodliaCorrectorI18n.message`Modo: ${label}`;
};

const getUniqueElements = (elements) => {
  const seen = new Set();
  return elements.filter((element) => {
    if (!element || seen.has(element)) {
      return false;
    }
    seen.add(element);
    return true;
  });
};

const ensureAssistantDomId = (element, prefix, index) => {
  if (!element) {
    return '';
  }

  if (!element.dataset.mcaDomId) {
    element.dataset.mcaDomId = `${prefix}-${index + 1}`;
  }

  return element.dataset.mcaDomId;
};

const getRubricRoot = () => {
  const explicitRoot = findTeacherControl('.gradingform_rubric, [data-grading-method="rubric"], #rubric-advancedgrading');
  if (explicitRoot) {
    return explicitRoot;
  }

  const criterion = [...document.querySelectorAll('[id^="advancedgrading-criteria-"]:not([id*="-levels-"])')]
    .find((element) => !isStudentAuthored(element) && !element.closest('.gradingform_guide'));
  return criterion?.closest('table, tbody, form, [data-region="grade"]') || null;
};

const getRubricCriterionElements = (root = getRubricRoot()) => {
  if (!root) {
    return [];
  }

  const isRealCriterion = (element) => {
    if (isStudentAuthored(element)) return false;
    const text = getVisibleText(element);
    const hasCriterionDescription = Boolean(
      element.querySelector(':scope > .description, :scope > th, :scope > .criteriondescription, .criteriondescription'),
    );
    const hasLevelControls = getRubricLevelElements(element).length > 0;
    return Boolean(text && hasCriterionDescription && hasLevelControls);
  };

  const primaryCriteria = getUniqueElements([
    ...root.querySelectorAll('tr.criterion, .criterion'),
  ]).filter(isRealCriterion);

  if (primaryCriteria.length > 0) {
    return primaryCriteria;
  }

  return getUniqueElements([
    ...root.querySelectorAll('[id^="advancedgrading-criteria-"]'),
  ]).filter((element) => /^advancedgrading-criteria-\d+$/.test(element.id || '') && isRealCriterion(element));
};

const getLabelControl = (label) => {
  if (!label?.htmlFor) {
    return null;
  }

  return document.getElementById(label.htmlFor);
};

const getRubricLevelElements = (criterionElement) => {
  if (!criterionElement) {
    return [];
  }

  const candidates = [
    ...criterionElement.querySelectorAll(
      'td.level[role="radio"], .levels td.level, .level[role="radio"], label[for*="level" i], input[type="radio"][name*="[levelid]"]',
    ),
  ].map((element) => (element.matches('input[type="radio"]') ? element.closest('.level, td, label') || element : element));

  return getUniqueElements(candidates)
    .filter((element) => {
      const text = getVisibleText(element);
      return (
        text ||
        element.querySelector('input[type="radio"], input[type="checkbox"], [role="radio"]') ||
        (element.matches('label') && getLabelControl(element))
      );
    });
};

const getRubricLevelScore = (levelElement) =>
  getVisibleText(levelElement?.querySelector?.('.scorevalue, .score'))
    .match(/-?\d+(?:[.,]\d+)?/)?.[0]
    ?.replace(',', '.') ||
  levelElement?.getAttribute?.('data-score') ||
  levelElement?.getAttribute?.('data-points') ||
  null;

const findLevelInput = (levelElement, criterionElement = null, levelIndex = -1) => {
  const directInput = levelElement?.querySelector?.('input[type="radio"], input[type="checkbox"]') || null;
  if (directInput) {
    return directInput;
  }

  const associatedInput = levelElement?.matches?.('label') ? getLabelControl(levelElement) : null;
  if (associatedInput) {
    return associatedInput;
  }

  if (criterionElement && levelIndex >= 0) {
    return [...criterionElement.querySelectorAll('input[type="radio"], input[type="checkbox"]')][levelIndex] || null;
  }

  return null;
};

const findLevelInputByValue = (criterionElement, levelValue = '') => {
  if (!criterionElement || !levelValue) {
    return null;
  }

  return (
    [...criterionElement.querySelectorAll('input[type="radio"], input[type="checkbox"]')].find(
      (input) => String(input.value) === String(levelValue),
    ) || null
  );
};

const findLevelInputByValues = (criterionElement, levelValues = []) => {
  for (const levelValue of levelValues) {
    const input = findLevelInputByValue(criterionElement, levelValue);
    if (input) {
      return input;
    }
  }

  return null;
};

const getRubricLevelValue = (levelElement) => {
  if (!levelElement) {
    return '';
  }

  const classMatch = String(levelElement.className || '').match(/(?:levelid|level-id)[_-]?(\d+)/i);
  if (classMatch?.[1]) {
    return classMatch[1];
  }

  const levelId =
    levelElement.getAttribute('data-level-id') ||
    levelElement.getAttribute('data-levelid') ||
    levelElement.getAttribute('aria-value') ||
    levelElement.querySelector('[data-level-id], [data-levelid]')?.getAttribute('data-level-id') ||
    levelElement.querySelector('[data-level-id], [data-levelid]')?.getAttribute('data-levelid') ||
    '';

  if (levelId) {
    return levelId;
  }

  const idMatch = levelElement.id?.match(/levels?[-_](\d+)/i) || levelElement.id?.match(/level[-_](\d+)/i);
  if (idMatch?.[1]) {
    return idMatch[1];
  }

  const onclickMatch = String(levelElement.getAttribute('onclick') || '').match(/(?:levelid|level|levels)[^0-9]+(\d+)/i);
  if (onclickMatch?.[1]) {
    return onclickMatch[1];
  }

  return '';
};

const getRubricLevelCandidateValues = (levelDefinition = null, levelElement = null) =>
  [
    levelDefinition?.value,
    levelDefinition?.levelValue,
    levelDefinition?.levelId,
    levelDefinition?.id,
    getRubricLevelValue(levelElement),
    levelDefinition?.score,
  ]
    .filter((value) => value !== undefined && value !== null && value !== '')
    .map((value) => String(value));

const findRubricLevelElementByValue = (criterionElement, levelValue = '') => {
  if (!criterionElement || !levelValue) {
    return null;
  }

  return (
    getRubricLevelElements(criterionElement).find(
      (levelElement) => String(getRubricLevelValue(levelElement)) === String(levelValue),
    ) || null
  );
};

const findRubricLevelElementByValues = (criterionElement, levelValues = []) => {
  for (const levelValue of levelValues) {
    const levelElement = findRubricLevelElementByValue(criterionElement, levelValue);
    if (levelElement) {
      return levelElement;
    }
  }

  return null;
};

const findRubricLevelHiddenInput = (criterionElement) => {
  if (!criterionElement) {
    return null;
  }

  return (
    criterionElement.querySelector(
      'input[type="hidden"][name*="[levelid]"], input[type="hidden"][name*="levelid" i], input[type="hidden"][id*="levelid" i]',
    ) ||
    null
  );
};

const getElementControlType = (element) => {
  if (!element) {
    return 'none';
  }

  if (element.matches?.('input[type="radio"]')) {
    return 'radio';
  }

  if (element.matches?.('input[type="checkbox"]')) {
    return 'checkbox';
  }

  if (element.matches?.('textarea')) {
    return 'textarea';
  }

  if (element.matches?.('input')) {
    return 'input';
  }

  if (element.matches?.('[contenteditable="true"]')) {
    return 'rich-text';
  }

  return element.getAttribute?.('role') || element.tagName?.toLowerCase() || 'element';
};

const extractRubric = () => {
  const rubricRoot = getRubricRoot();
  if (!rubricRoot) {
    return [];
  }

  const criterionRows = getRubricCriterionElements(rubricRoot);

  return criterionRows
    .map((row, index) => {
      const fallbackId = ensureAssistantDomId(row, 'criterion', index);
      const id =
        row.getAttribute('data-criterion-id') ||
        row.id ||
        row.querySelector('input[name*="criterion" i]')?.name ||
        fallbackId;
      row.dataset.mcaCriterionId = id;

      const description =
        getVisibleText(row.querySelector('.description, .criteriondescription, th')) ||
        getVisibleText(row).slice(0, 500);

      const levelNodes = getRubricLevelElements(row);

      const levels = levelNodes.map((levelNode, levelIndex) => {
        const input = findLevelInput(levelNode, row, levelIndex);
        levelNode.dataset.mcaLevelIndex = String(levelIndex);
        if (input) {
          input.dataset.mcaCriterionId = id;
          input.dataset.mcaLevelIndex = String(levelIndex);
        }

        return {
          index: levelIndex,
          text: getVisibleText(levelNode),
          value: input?.value || getRubricLevelValue(levelNode) || null,
          score: getRubricLevelScore(levelNode),
          selectable: Boolean(input || levelNode.matches('[role="radio"], label') || levelNode.onclick),
          selected:
            Boolean(input?.checked) ||
            levelNode.classList.contains('checked') ||
            levelNode.classList.contains('selected') ||
            levelNode.getAttribute('aria-checked') === 'true',
        };
      });

      const commentBox = findCriterionCommentBox(row);
      return {
        id,
        description,
        levels,
        controls: {
          levelSelection: levels.some((level) => level.selectable),
          criterionComment: Boolean(commentBox),
          criterionCommentType: getElementControlType(commentBox),
        },
      };
    })
    .filter((criterion) => criterion.description || criterion.levels.length > 0);
};

// Moodle marking guide (gradingform_guide renderer, unchanged from 4.5 to 5.2):
// <div class="gradingform_guide evaluate editable"><table class="criteria"><tr class="criterion" id="advancedgrading-criteria-12">
// <td class="descriptionreadonly"><div class="criterionshortname"/><div class="criteriondescription"/><div class="criteriondescriptionmarkers"/></td>
// <td class="remark"><textarea name="advancedgrading[criteria][12][remark]"/></td>
// <td class="score"><input type="text" name="advancedgrading[criteria][12][score]"/><div>/10</div></td></tr>.
// A locked or overridden grade renders "evaluate frozen" with no score input; review and view modes are read-only.
const getGuideRoot = () => findTeacherControl('.gradingform_guide, [data-grading-method="guide"]');

const isGuideFrozen = (element) => Boolean(element?.closest('.gradingform_guide.frozen, .gradingform_guide.review, .gradingform_guide.view'));

const getGuideCriterionElements = (root = getGuideRoot()) => root
  ? getUniqueElements([...root.querySelectorAll('.criterion, tr[id*="criterion" i], [data-criterion-id]')])
    .filter((row) => !row.closest('table.comments') && !/-comments-/.test(row.id || '') && !row.parentElement?.closest('.criterion, [data-criterion-id]'))
  : [];

const findGuideScoreInput = (row) => row?.querySelector('input[name$="[score]"], input[id$="-score"]') || null;
const findGuideRemarkBox = (row) => row?.querySelector('textarea[name$="[remark]"], textarea[id$="-remark"]') || null;

const getGuideMaxScore = (row) => {
  const declared = findGuideScoreInput(row)?.getAttribute('max');
  if (declared?.trim() && Number.isFinite(Number(declared))) return Number(declared);
  const text = getVisibleText(row.querySelector('td.score, .score')) || getVisibleText(row.querySelector('.criteriondescriptionscore'));
  const match = text.match(/\/\s*(\d+(?:[.,]\d+)?)/) || (row.querySelector('.criteriondescriptionscore') ? text.match(/(\d+(?:[.,]\d+)?)/) : null);
  return match ? Number(match[1].replace(',', '.')) : null;
};

const extractGradingGuide = () => {
  const guideRoot = getGuideRoot();
  if (!guideRoot) {
    return [];
  }

  return getGuideCriterionElements(guideRoot)
    .map((row, index) => {
      const scoreInput = findGuideScoreInput(row);
      const remarkBox = findGuideRemarkBox(row);
      const shortName = getVisibleText(row.querySelector('.criterionshortname'));
      // textContent: Moodle hides the student or marker descriptions with a "hide" class by user preference.
      const description = (row.querySelector('.criteriondescription, .description')?.textContent || '').replace(/\s+/g, ' ').trim();
      return {
        id: row.getAttribute('data-criterion-id') || row.id || `guide-criterion-${index + 1}`,
        shortName,
        description: description || shortName || getVisibleText(row.querySelector('th')) || getVisibleText(row).slice(0, 500),
        markerDescription: (row.querySelector('.criteriondescriptionmarkers')?.textContent || '').replace(/\s+/g, ' ').trim(),
        maxScore: getGuideMaxScore(row),
        controls: {
          score: Boolean(scoreInput && !isGuideFrozen(scoreInput) && isWritableElement(scoreInput)),
          remark: Boolean(remarkBox && !isGuideFrozen(remarkBox) && isWritableElement(remarkBox)),
        },
      };
    })
    .filter((criterion) => criterion.description);
};

const findGuideCriterionElement = (criterionId) => getGuideCriterionElements().find((row, index) =>
  (row.getAttribute('data-criterion-id') || row.id || `guide-criterion-${index + 1}`) === criterionId) || null;

// Scale grading renders <select name="grade"> with "-1" for "No grade" and one option per scale item.
// A locked grade is frozen by Moodle into static text, so it has no select.
const findGradeScaleSelect = () => [...document.querySelectorAll('select#id_grade, select[name="grade"]')]
  .find((select) => !isStudentAuthored(select) && !select.disabled) || null;

const extractGradeScaleOptions = (select = findGradeScaleSelect()) => [...(select?.options || [])]
  .map((option) => ({ value: option.value, label: option.textContent.replace(/\s+/g, ' ').trim() }))
  .filter((option) => option.value !== '-1' && option.value !== '' && option.label);

const extractCorrectionMethod = () => {
  const rubric = extractRubric();
  if (rubric.length > 0) {
    return {
      type: 'rubric',
      rubric,
      guide: [],
    };
  }

  const guide = extractGradingGuide();
  if (guide.length > 0) {
    return {
      type: 'grading-guide',
      rubric: [],
      guide,
    };
  }

  return {
    type: findGradeInput() ? 'simple-direct' : 'manual',
    rubric: [],
    guide: [],
  };
};

const extractSubmissionText = () => {
  const onlineText = extractOnlineText();
  if (onlineText) {
    return onlineText;
  }

  return '';
};

const isMoodleLoadingNode = (element) =>
  Boolean(
    element?.querySelector?.(
      'img[src*="/y/loading"], img[title*="Cargando" i], img[alt*="Cargando" i], .loadingicon, .spinner',
    ),
  );

const isGradingPanelReady = () => {
  const gradePanel = document.querySelector('[data-region="grade"]');
  if (!gradePanel || isMoodleLoadingNode(gradePanel)) {
    return false;
  }

  return Boolean(
    gradePanel.querySelector(
      '.gradingform_rubric, [data-grading-method="rubric"], #rubric-advancedgrading, [id*="advancedgrading"][id*="criteria"], input[name*="[levelid]"], .gradingform_guide, [data-grading-method="guide"], textarea, input[name*="grade" i], [contenteditable="true"]',
    ) || getVisibleText(gradePanel).length > 40,
  );
};

const waitForGradingPanelReady = (timeoutMs = 30_000) => {
  if (isGradingPanelReady()) {
    return Promise.resolve(true);
  }

  return new Promise((resolve) => {
    const finish = (ready) => {
      observer.disconnect();
      clearTimeout(timeoutId);
      resolve(ready);
    };

    const observer = new MutationObserver(() => {
      if (isGradingPanelReady()) {
        finish(true);
      }
    });

    observer.observe(document.body, { childList: true, subtree: true });
    const timeoutId = setTimeout(() => finish(isGradingPanelReady()), timeoutMs);
  });
};

// Resolves once the page has had no DOM changes for quietMs (or after maxMs).
const waitForQuietPage = (quietMs = 500, maxMs = 5000) => new Promise((resolve) => {
  let quietTimer;
  const finish = () => { clearTimeout(quietTimer); clearTimeout(maxTimer); observer.disconnect(); resolve(); };
  const observer = new MutationObserver(() => { clearTimeout(quietTimer); quietTimer = setTimeout(finish, quietMs); });
  const maxTimer = setTimeout(finish, maxMs);
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  quietTimer = setTimeout(finish, quietMs);
});

// A real Moodle grader keeps filling the student's form after it appears, which
// resets the panel as a page change. Extraction for the same student and attempt
// is repeated once the page is quiet, up to three times.
const extractAssignmentData = async () => {
  for (let attempt = 1; ; attempt++) {
    const studentKey = currentStudentKey();
    try {
      return await extractAssignmentDataOnce();
    } catch (error) {
      if (attempt >= 3 || !error.gradingContextChanged || currentStudentKey() !== studentKey) throw error;
      await waitForQuietPage();
    }
  }
};

const extractAssignmentDataOnce = async () => {
  await waitForGradingPanelReady();
  const gradingContext = getGradingContext();
  const descriptionLink = extractAssignmentDescriptionLink();
  const linkedDescription = await fetchAssignmentDescription(descriptionLink);
  const submissionFiles = extractSubmissionFiles();
  const correctionMethod = extractCorrectionMethod();
  const finalFeedbackBox = findCommentBox();
  const gradeInput = findGradeInput();
  const gradeScaleOptions = extractGradeScaleOptions();
  const rubric = correctionMethod.rubric;
  const inlinePrompt = extractDescriptionFromDocument(document);
  const assignmentFiles = extractAssignmentFiles(document);
  const omittedOnlineImages = extractOnlineSubmissionImages().omitted;
  for (const file of linkedDescription?.files || []) {
    if (!assignmentFiles.some((existing) => existing.url === file.url)) assignmentFiles.push(file);
  }
  assignmentFiles.forEach((file, index) => { file.id = `assignment-file-${index + 1}`; });
  const statementLinks = extractStatementLinks(document, location.href, assignmentFiles);
  for (const link of linkedDescription?.links || []) {
    if (statementLinks.length < 20 && !statementLinks.some((existing) => existing.url === link.url)) statementLinks.push(link);
  }
  assertGradingContext(gradingContext);

  return {
    gradingContext,
    page: getPageContext(),
    instructionContext: getInstructionContext(),
    courseName: extractCourseName(),
    studentName: extractStudentName(),
    assignmentTitle: extractAssignmentTitle() || linkedDescription?.title || cleanAssignmentTitle(descriptionLink?.label),
    assignmentDescriptionLink: descriptionLink,
    linkedAssignmentDescription: linkedDescription,
    assignmentPrompt: linkedDescription?.text || inlinePrompt,
    assignmentFiles,
    statementLinks,
    correctionMethod: correctionMethod.type,
    submissionStatus: getFieldRows(document).slice(0, 30),
    submissionFiles,
    submissionText: extractSubmissionText(),
    submissionImageLimitations: omittedOnlineImages
      ? [{ reason: 'inline-images-outside-moodle-or-unsupported-url', count: omittedOnlineImages }] : [],
    rubric,
    gradingGuide: correctionMethod.guide,
    gradeScaleOptions: gradeInput ? [] : gradeScaleOptions,
    gradingControls: {
      grade: Boolean(gradeInput),
      gradeType: getElementControlType(gradeInput),
      // Scale grading renders a select; the AI chooses one of its item labels.
      gradeScale: !gradeInput && gradeScaleOptions.length > 0,
      guideCriteriaWithScoreInputs: correctionMethod.guide.filter((criterion) => criterion.controls.score).length,
      guideCriteriaWithRemarkBoxes: correctionMethod.guide.filter((criterion) => criterion.controls.remark).length,
      finalFeedback: Boolean(finalFeedbackBox),
      finalFeedbackType: getElementControlType(finalFeedbackBox),
      rubricCriteriaWithLevelControls: rubric.filter(
        (criterion) => criterion.controls?.levelSelection,
      ).length,
      rubricCriteriaWithCommentBoxes: rubric.filter(
        (criterion) => criterion.controls?.criterionComment,
      ).length,
    },
    maxScore: extractMaxScore(),
  };
};

const findGradeInput = () => {
  for (const selector of ['#id_grade', 'input[name="grade"]', '[data-region="grade"] input[name*="grade" i]']) {
    // Marking guide score inputs ("advancedgrading[criteria][12][score]") are not the grade.
    const candidate = [...document.querySelectorAll(selector)].find((input) =>
      !isStudentAuthored(input) && ['text', 'number'].includes(input.type) && !input.disabled && !input.readOnly && !/^advancedgrading\[/i.test(input.name || ''));
    if (candidate) return candidate;
  }
  return null;
};

const findCommentBox = () => {
  const selectors = [
    'textarea[name="assignfeedbackcomments_editor[text]"]',
    'textarea[name*="assignfeedbackcomments" i]',
    'textarea[id*="assignfeedbackcomments" i]',
    '#id_assignfeedbackcomments_editor textarea',
    '#id_assignfeedbackcomments_editor',
    '#id_assignfeedbackcomments_editoreditable',
    '[id*="assignfeedbackcomments_editor"][contenteditable="true"]',
    '[id*="assignfeedbackcomments"][contenteditable="true"]',
    '.assignfeedback_comments textarea',
    '.assignfeedback_comments [contenteditable="true"]',
    '[data-fieldtype="editor"] textarea[name*="comment" i]',
    'textarea[name*="comment" i]:not([name*="remark" i]):not([name*="criteria" i])',
    'textarea[id*="comment" i]:not([id*="remark" i]):not([id*="criteria" i])',
    '[contenteditable="true"][id*="assignfeedbackcomments" i]',
  ];

  for (const selector of selectors) {
    const element = findTeacherControl(selector);
    if (element) {
      return element;
    }
  }

  return null;
};

const findAssociatedEditable = (element) => {
  if (!element) {
    return null;
  }

  if (element.matches?.('[contenteditable="true"]')) {
    return element;
  }

  const id = element.id || '';
  const candidates = [];
  if (id) {
    candidates.push(
      `#${CSS.escape(id)}editable`,
      `#${CSS.escape(id)}_editable`,
      `#${CSS.escape(id)}-editable`,
      `[data-field="${CSS.escape(id)}"] [contenteditable="true"]`,
    );
  }

  const wrapper = element.closest?.('.editor_atto, .editor_tiny, [data-fieldtype="editor"], .form-group, .fitem, .felement');
  if (wrapper) {
    candidates.push('[contenteditable="true"]');
  }

  for (const selector of candidates) {
    const editable = (wrapper || document).querySelector(selector);
    if (editable) {
      return editable;
    }
  }

  return null;
};

const setTinyMceIframeValue = (element, value, markup = null) => {
  const id = element?.id || '';
  if (!id) {
    return false;
  }

  const frame = document.getElementById(`${id}_ifr`);
  const body = frame?.contentDocument?.body;
  if (!body) {
    return false;
  }

  if (markup === null) body.textContent = value;
  else body.innerHTML = markup;
  body.dispatchEvent(new Event('input', { bubbles: true }));
  body.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
};

const findCriterionElement = (criterionId) => getRubricCriterionElements().find(criterion =>
  criterion.id === criterionId || criterion.dataset.mcaCriterionId === criterionId ||
  criterion.getAttribute('data-criterion-id') === criterionId ||
  criterion.querySelector('input[name*="criterion" i]')?.name === criterionId) || null;

const findCriterionCommentBox = (criterionElement) => {
  if (!criterionElement) {
    return null;
  }

  const selectors = [
    'textarea[name*="remark" i]',
    'textarea[id*="remark" i]',
    'textarea[name*="comment" i]',
    'textarea[id*="comment" i]',
    'input[type="text"][name*="remark" i]',
    '[contenteditable="true"]',
  ];

  for (const selector of selectors) {
    const element = criterionElement.querySelector(selector);
    if (element) {
      return element;
    }
  }

  return null;
};

const isWritableElement = (element) => Boolean(element && !element.matches(':disabled') && !element.readOnly &&
  !element.closest('[inert], [aria-disabled="true"]') &&
  (!element.id || document.getElementById(`${element.id}_ifr`)?.contentDocument?.body?.getAttribute('contenteditable') !== 'false'));

const escapeHtml = (text) => String(text).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

// Moodle stores editor feedback as HTML. Escape the AI text and keep its
// paragraphs and line breaks; nothing in it is interpreted as markup.
const textToHtml = (text) => String(text).replace(/\r\n?/g, '\n').trim().split(/\n{2,}/)
  .map(paragraph => `<p>${escapeHtml(paragraph).replace(/\n/g, '<br>')}</p>`).join('');

// An editor (TinyMCE, Atto) or an explicit FORMAT_HTML (1) means the field holds HTML.
const isHtmlFeedbackField = (element) => {
  const name = element?.getAttribute?.('name') || '';
  const format = name.endsWith('[text]') ? document.querySelector(`[name="${CSS.escape(name.replace(/\[text\]$/, '[format]'))}"]`)?.value : undefined;
  if (format !== undefined && format !== '') return format === '1';
  return Boolean(element?.matches?.('[contenteditable="true"]') || findAssociatedEditable(element) ||
    element?.id && document.getElementById(`${element.id}_ifr`));
};

// FORMAT_MOODLE (0) keeps line breaks but is cleaned as HTML when shown, so "<stdio.h>" must be escaped.
const isMoodleFormatField = (element) => {
  const name = element?.getAttribute?.('name') || '';
  return name.endsWith('[text]') && document.querySelector(`[name="${CSS.escape(name.replace(/\[text\]$/, '[format]'))}"]`)?.value === '0';
};

const setElementValue = (element, value, { html = false } = {}) => {
  if (!isWritableElement(element)) {
    return false;
  }

  const editable = findAssociatedEditable(element);
  const markup = html ? textToHtml(value) : null;

  if ('value' in element) {
    element.value = markup ?? value;
  } else if (markup !== null) {
    element.innerHTML = markup;
  } else {
    element.textContent = value;
  }

  if (editable && editable !== element) {
    if (markup !== null) editable.innerHTML = markup;
    else editable.textContent = value;
    editable.dispatchEvent(new Event('input', { bubbles: true }));
    editable.dispatchEvent(new Event('change', { bubbles: true }));
  }
  setTinyMceIframeValue(element, value, markup);

  element.dispatchEvent(new Event('input', { bubbles: true }));
  element.dispatchEvent(new Event('change', { bubbles: true }));
  element.dispatchEvent(new Event('blur', { bubbles: true }));
  return true;
};

const clickElement = (element) => {
  if (!element) {
    return false;
  }

  if (typeof PointerEvent === 'function') {
    element.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
    element.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true }));
  }
  element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
  element.click();
  element.dispatchEvent(new Event('input', { bubbles: true }));
  element.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
};

const selectInputChoice = (input) => {
  if (!isWritableElement(input)) {
    return false;
  }

  if (input.checked) {
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }

  clickElement(input);

  if (!input.checked) {
    input.checked = true;
    input.setAttribute('checked', 'checked');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  return Boolean(input.checked);
};

const markRubricLevelElement = (criterionElement, targetLevel, input = null) => {
  if (!targetLevel) {
    return false;
  }

  const selectedInput = input || targetLevel.querySelector?.('input[type="radio"], input[type="checkbox"]') || null;
  for (const level of getRubricLevelElements(criterionElement)) {
    const selected = level === targetLevel || level.contains(targetLevel);
    level.classList.toggle('checked', selected);
    level.classList.toggle('selected', selected);
    if (level.getAttribute('role') === 'radio') {
      level.setAttribute('aria-checked', selected ? 'true' : 'false');
    }
  }

  if (selectedInput) {
    const peerInputs = selectedInput.name
      ? [...criterionElement.querySelectorAll(`input[type="radio"][name="${CSS.escape(selectedInput.name)}"]`)]
      : [selectedInput];

    for (const peerInput of peerInputs) {
      const selected = peerInput === selectedInput;
      peerInput.checked = selected;
      if (selected) {
        peerInput.setAttribute('checked', 'checked');
      } else {
        peerInput.removeAttribute('checked');
      }
      peerInput.dispatchEvent(new Event('input', { bubbles: true }));
      peerInput.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  targetLevel.dispatchEvent(new Event('input', { bubbles: true }));
  targetLevel.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
};

const getRubricSelectionTarget = (criterionElement, levelIndex, expectedLevelValues = []) => {
  const expectedValues = Array.isArray(expectedLevelValues)
    ? expectedLevelValues.map((value) => String(value))
    : [String(expectedLevelValues || '')].filter(Boolean);
  const levelNodes = getRubricLevelElements(criterionElement);
  const targetLevel = levelNodes[levelIndex] || findRubricLevelElementByValues(criterionElement, expectedValues) || null;
  const levelValues = getRubricLevelCandidateValues(null, targetLevel);
  const candidateValues = [...new Set([...expectedValues, ...levelValues])];

  const input = findLevelInputByValues(criterionElement, candidateValues) || findLevelInput(targetLevel, criterionElement, levelIndex);
  return { expectedValues, levelNodes, targetLevel, candidateValues, input };
};

// Moodle renders a rubric in DISPLAY_EVAL_FROZEN mode ("evaluate frozen")
// when the grade is locked or overridden in the gradebook. Its hidden levelid
// inputs are displayed but never saved, so writing them would falsely report success.
const isRubricFrozen = (criterionElement) => Boolean(criterionElement?.closest('.gradingform_rubric.frozen, .gradingform_rubric.review, .gradingform_rubric.view'));

const selectRubricLevel = (criterionElement, levelIndex, expectedLevelValues = []) => {
  if (!criterionElement || !Number.isInteger(levelIndex)) {
    return { applied: false, reason: 'missing-criterion-or-level-index' };
  }
  const { expectedValues, levelNodes, targetLevel, candidateValues, input } = getRubricSelectionTarget(criterionElement, levelIndex, expectedLevelValues);
  if (isRubricFrozen(criterionElement) || !isWritableElement(criterionElement) || input && !isWritableElement(input) || targetLevel && !isWritableElement(targetLevel)) {
    return { applied: false, reason: 'locked-grading-field' };
  }

  if (input) {
    if (targetLevel) {
      clickElement(targetLevel);
    }
    const selected = selectInputChoice(input);
    markRubricLevelElement(criterionElement, targetLevel || input.closest('.level, td, label'), input);
    return {
      applied: selected,
      reason: selected ? undefined : 'input-not-checked-after-selection',
      method: targetLevel ? 'cell+input' : 'input',
      levelCount: levelNodes.length,
      levelIndex,
      expectedLevelValues: candidateValues,
      inputName: input.name || '',
      inputValue: input.value || '',
      inputType: input.type || '',
    };
  }

  if (targetLevel) {
    const hiddenLevelInput = findRubricLevelHiddenInput(criterionElement);
    const levelValue = getRubricLevelValue(targetLevel) || expectedValues[0] || '';
    if (hiddenLevelInput && levelValue) {
      setElementValue(hiddenLevelInput, levelValue);
    }
    clickElement(targetLevel);
    markRubricLevelElement(criterionElement, targetLevel);
    return {
      applied: true,
      method: hiddenLevelInput && levelValue ? 'hidden+cell' : 'cell',
      levelCount: levelNodes.length,
      levelIndex,
      expectedLevelValues: candidateValues,
      hiddenName: hiddenLevelInput?.name || '',
      hiddenValue: hiddenLevelInput?.value || '',
      levelValue,
    };
  }

  return {
    applied: false,
    reason: 'target-level-not-found',
    levelCount: levelNodes.length,
    levelIndex,
    expectedLevelValues: expectedValues,
  };
};

const getRubricCriterionDefinition = (selection = {}) =>
  (currentAssignmentData?.rubric || []).find(criterion => criterion.id === selection.criterionId) || null;

const getRubricLevelDefinition = (criterionDefinition = null, levelIndex = -1) => {
  if (!criterionDefinition || !Number.isInteger(levelIndex)) {
    return null;
  }

  return (
    (criterionDefinition.levels || []).find((level) => Number(level?.index) === levelIndex) ||
    null
  );
};

const applyRubricSelections = (rubricSelections) => {
  if (!Array.isArray(rubricSelections)) {
    return { levelsApplied: 0, commentsApplied: 0, details: [] };
  }

  let applied = 0;
  let commentsApplied = 0;
  const details = [];

  for (const [selectionIndex, selection] of rubricSelections.entries()) {
    const criterionId = selection?.criterionId;
    const levelIndex = selection?.levelIndex;
    if (!Number.isInteger(levelIndex)) {
      details.push({
        selectionIndex,
        criterionId: criterionId || '',
        applied: false,
        commentApplied: false,
        reason: 'invalid-level-index',
      });
      continue;
    }

    const criterionDefinition = getRubricCriterionDefinition(selection);
    const criterion = findCriterionElement(criterionId);
    const levelDefinition = getRubricLevelDefinition(criterionDefinition, levelIndex);
    const expectedLevelValues = getRubricLevelCandidateValues(levelDefinition);
    const levelResult = selectRubricLevel(criterion, levelIndex, expectedLevelValues);

    if (levelResult.applied) {
      applied += 1;
    }

    const criterionFeedback =
      selection?.criterionFeedback ||
      selection?.feedback ||
      selection?.comment ||
      selection?.reason ||
      '';

    const commentBox = findCriterionCommentBox(criterion);
    const commentApplied = Boolean(criterionFeedback && setElementValue(commentBox, criterionFeedback));
    if (commentApplied) {
      commentsApplied += 1;
    }

    details.push({
      selectionIndex,
      criterionId: criterionId || '',
      criterionFound: Boolean(criterion),
      commentFound: Boolean(commentBox),
      commentApplied,
      ...levelResult,
    });
  }

  return {
    levelsApplied: applied,
    commentsApplied,
    details,
  };
};

const applyCorrection = (correction) => {
  const parsedInput = correction?.parsed || correction;
  const rawScore = parsedInput?.score;
  const maximum = getExpectedMaxScore(currentAssignmentData || {});
  if (rawScore !== undefined && rawScore !== null &&
      (!['number', 'string'].includes(typeof rawScore) || String(rawScore).trim() === '' ||
       !Number.isFinite(Number(rawScore)) || Number(rawScore) < 0 || maximum !== null && Number(rawScore) > maximum)) {
    throw new Error(MoodliaCorrectorI18n.t('La nota no es válida para esta tarea. Revisa la corrección antes de aplicarla.'));
  }
  if (!parsedInput || typeof parsedInput !== 'object' || Array.isArray(parsedInput)) throw new Error(MoodliaCorrectorI18n.t('La corrección debe ser un objeto JSON.'));
  const parsed = normalizeCorrectionResponse(parsedInput, currentAssignmentData || {});
  if (!parsed) throw new Error(MoodliaCorrectorI18n.t('El JSON no contiene una corrección válida.'));
  if (parsed.guideScores?.some((entry) => entry.score === null || !entry.remark)) {
    throw new Error(MoodliaCorrectorI18n.t('La guía de evaluación necesita una puntuación válida y un comentario para cada criterio. Revisa la corrección antes de aplicarla.'));
  }
  if (parsed?.needsRepair || parsed?.rubricSelections?.some((selection) => !Number.isInteger(selection.levelIndex))) {
    throw new Error(MoodliaCorrectorI18n.t('La rúbrica contiene una selección inválida. Revisa la corrección antes de aplicarla.'));
  }
  const scaleProvided = typeof parsedInput.scaleGrade === 'string' && parsedInput.scaleGrade.trim() !== '';
  if (scaleProvided && !parsed.scaleGrade) {
    throw new Error(MoodliaCorrectorI18n.t('La nota de escala no coincide con ningún valor de la escala de Moodle. Revisa la corrección antes de aplicarla.'));
  }
  const scaleSelect = parsed.scaleGrade ? findGradeScaleSelect() : null;
  const scaleOption = scaleSelect && (currentAssignmentData?.gradeScaleOptions || []).find((option) => option.label === parsed.scaleGrade);
  if (parsed.scaleGrade && (!scaleSelect || !scaleOption || ![...scaleSelect.options].some((option) => option.value === scaleOption.value) || !isWritableElement(scaleSelect))) {
    throw new Error(MoodliaCorrectorI18n.t('Moodle has locked a grading field. Unlock it or reload the grading page before applying a correction.'));
  }
  const guideTargets = (parsed.guideScores || []).map((entry) => {
    const row = findGuideCriterionElement(entry.criterionId);
    return { entry, row, scoreInput: findGuideScoreInput(row), remarkBox: findGuideRemarkBox(row) };
  });
  // A frozen guide (grade locked or overridden in the gradebook) is never written, like a frozen rubric.
  if (guideTargets.some(({ row, scoreInput, remarkBox }) => !row || !scoreInput || isGuideFrozen(row) ||
      !isWritableElement(scoreInput) || remarkBox && !isWritableElement(remarkBox))) {
    throw new Error(MoodliaCorrectorI18n.t('Moodle has locked a grading field. Unlock it or reload the grading page before applying a correction.'));
  }
  for (const selection of parsed.rubricSelections || []) {
    const definition = getRubricCriterionDefinition(selection);
    const criterion = findCriterionElement(selection.criterionId);
    const level = getRubricLevelDefinition(definition, selection.levelIndex);
    if (!definition || !criterion || !level) {
      throw new Error(MoodliaCorrectorI18n.t('No se ha podido identificar el criterio de rúbrica. Actualiza los datos antes de aplicar.'));
    }
    const target = getRubricSelectionTarget(criterion, selection.levelIndex, getRubricLevelCandidateValues(level));
    const hidden = findRubricLevelHiddenInput(criterion);
    const comment = findCriterionCommentBox(criterion);
    if (isRubricFrozen(criterion) || !isWritableElement(criterion) || !target.targetLevel && !target.input ||
        [target.targetLevel, target.input, hidden, comment].some(element => element && !isWritableElement(element))) {
      throw new Error(MoodliaCorrectorI18n.t('Moodle has locked a grading field. Unlock it or reload the grading page before applying a correction.'));
    }
  }
  const feedback = parsed?.studentFeedback || parsed?.feedback || '';
  const score = parsed?.score;
  const commentBox = findCommentBox();
  const gradeInput = findGradeInput();
  // Validate all known targets before the first Moodle field or editor is changed.
  if (feedback && commentBox && (!isWritableElement(commentBox) ||
      findAssociatedEditable(commentBox) && !isWritableElement(findAssociatedEditable(commentBox)))) {
    throw new Error(MoodliaCorrectorI18n.t('Moodle has locked a grading field. Unlock it or reload the grading page before applying a correction.'));
  }

  const commentApplied = feedback
    ? setElementValue(commentBox, isMoodleFormatField(commentBox) ? escapeHtml(feedback) : feedback, { html: isHtmlFeedbackField(commentBox) })
    : false;
  const gradeApplied =
    score !== undefined && score !== null ? setElementValue(gradeInput, String(score)) : false;
  const rubricApplied = applyRubricSelections(parsed?.rubricSelections);
  // Moodle's validation uses is_numeric(), so scores are written with a dot decimal separator.
  const guideDetails = guideTargets.map(({ entry, scoreInput, remarkBox }) => ({
    criterionId: entry.criterionId,
    scoreApplied: setElementValue(scoreInput, String(entry.score)),
    remarkApplied: Boolean(remarkBox && setElementValue(remarkBox, entry.remark)),
  }));
  const scaleApplied = Boolean(scaleOption && setElementValue(scaleSelect, scaleOption.value));
  const guideRoot = getGuideRoot();
  const result = {
    // The proposed score, before validation drops it for a form without a grade field.
    scoreProvided: rawScore !== undefined && rawScore !== null,
    // A graded assignment whose form shows no grade input: Moodle's static "grade locked" element
    // (gradedisabled), or a detected maximum. The AI was then not asked for a score.
    gradeExpected: maximum !== null || Boolean(document.querySelector('#fitem_id_gradedisabled, #id_gradedisabled')) || Boolean(guideRoot),
    scaleProvided: Boolean(parsed.scaleGrade),
    scaleApplied,
    guideScoreCount: guideTargets.length,
    guideCriteriaFound: getGuideCriterionElements(guideRoot).filter((row) => !isGuideFrozen(row) && isWritableElement(findGuideScoreInput(row))).length,
    guideScoresApplied: guideDetails.filter((detail) => detail.scoreApplied).length,
    guideRemarksApplied: guideDetails.filter((detail) => detail.remarkApplied).length,
    guideDetails,
    feedbackProvided: Boolean(feedback),
    commentFound: Boolean(commentBox),
    gradeFound: Boolean(gradeInput),
    rubricSelectionCount: Array.isArray(parsed?.rubricSelections) ? parsed.rubricSelections.length : 0,
    rubricCriteriaFound: getRubricCriterionElements().length,
    commentApplied,
    gradeApplied,
    rubricLevelsApplied: rubricApplied.levelsApplied,
    rubricCommentsApplied: rubricApplied.commentsApplied,
    rubricDetails: rubricApplied.details,
  };

  addPanelDiagnostic('apply.result', result);

  return result;
};

// The status says what Moodle actually received: a grade locked or overridden in the
// gradebook has no input, and some forms have no feedback box.
const appliedStatus = (result) => {
  const gradeMissing = result?.scoreProvided && !result.gradeApplied && !result.rubricSelectionCount && !result.guideScoreCount && !result.scaleApplied ||
    result?.scaleProvided && !result.scaleApplied ||
    result?.guideScoreCount > 0 && result.guideScoresApplied < result.guideScoreCount ||
    result?.gradeExpected && !result.gradeFound && !result.rubricCriteriaFound && !result.guideCriteriaFound;
  const commentMissing = result?.feedbackProvided && !result.commentApplied;
  if (gradeMissing && commentMissing) return MoodliaCorrectorI18n.t('No se ha podido aplicar ni la nota ni los comentarios: Moodle no muestra campos editables. Copia la sugerencia a mano.');
  if (gradeMissing) return MoodliaCorrectorI18n.t('Comentarios aplicados, pero no la nota: Moodle no muestra un campo de nota editable (puede estar bloqueada o modificada en el libro de calificaciones). Introdúcela a mano.');
  if (commentMissing) return MoodliaCorrectorI18n.t('Nota aplicada, pero no se ha encontrado el cuadro de comentarios. Copia los comentarios a mano desde la sugerencia.');
  return MoodliaCorrectorI18n.t('Corrección aplicada en Moodle. Revisa la nota y los comentarios antes de guardar.');
};

const applyCorrectionWhenReady = async (correction) => {
  await waitForGradingPanelReady();
  assertGradingContext(correction?.gradingContext || currentAssignmentData?.gradingContext);
  return applyCorrection(correction);
};

const sendBackgroundMessage = (message) => MoodliaCorrectorRuntime.send(message);

const { getExpectedMaxScore, getFinalComment, normalizeCorrectionResponse } = MoodliaCorrectorSchema;

// Status text for the progress the service worker reports during a correction.
const progressStatus = (progress = {}) => {
  const { current, total } = progress;
  switch (progress.stage) {
    case 'plan': {
      const { plural } = MoodliaCorrectorI18n;
      return MoodliaCorrectorI18n.message`Se enviarán ${plural(Number(progress.pages) || 0, '$1 página', '$1 páginas')}, ${plural(Number(progress.images) || 0, '$1 imagen', '$1 imágenes')} y unos ${Math.round(Number(progress.estimatedTokens) || 0).toLocaleString()} tokens en ${plural(Number(progress.blocks) || 1, '$1 bloque', '$1 bloques')}.`;
    }
    case 'download': return MoodliaCorrectorI18n.message`Descargando archivos de Moodle (${current} de ${total})...`;
    case 'read': return MoodliaCorrectorI18n.message`Leyendo archivos (${current} de ${total})...`;
    case 'model': return MoodliaCorrectorI18n.t('Comprobando el modelo...');
    case 'review': return MoodliaCorrectorI18n.message`Revisando la evidencia por bloques (${current} de ${total})...`;
    case 'grade': return MoodliaCorrectorI18n.t('Redactando la corrección...');
    case 'repair': return MoodliaCorrectorI18n.t('Completando la respuesta de la IA...');
    default: return '';
  }
};

let activeCorrectionRequestId = null;
const requestAiCorrectionFromPage = async (assignmentData, { onProgress } = {}) => {
  if (activeCorrectionRequestId) throw new Error(MoodliaCorrectorI18n.t('Ya hay una corrección en curso.'));
  const gradingContext = assignmentData.gradingContext;
  assertGradingContext(gradingContext);
  const requestId = crypto.randomUUID();
  activeCorrectionRequestId = requestId;
  try {
    const response = await MoodliaCorrectorRuntime.send({
      type: 'mca.correctAssignment',
      assignmentData,
      requestId,
    }, { onProgress: progress => { if (activeCorrectionRequestId === requestId) onProgress?.(progress); } });

    assertGradingContext(gradingContext);
    if (!response?.ok) {
      throw new Error(response?.error || MoodliaCorrectorI18n.t('La corrección con IA ha fallado.'));
    }

    return { ...response.correction, gradingContext };
  } finally {
    if (activeCorrectionRequestId === requestId) activeCorrectionRequestId = null;
  }
};

let correctionCancelRequested = false;
const cancelCorrectionFromPage = async () => {
  if (!activeCorrectionRequestId) return;
  correctionCancelRequested = true;
  const response = await sendBackgroundMessage({ type: 'mca.cancelCorrection', requestId: activeCorrectionRequestId });
  if (!response?.ok) throw new Error(response?.error || MoodliaCorrectorI18n.t('No se ha podido cancelar.'));
};

const createTextBlock = (text, emptyText = MoodliaCorrectorI18n.t('No detectado')) => {
  const block = document.createElement('div');
  block.className = 'text-block';
  block.textContent = text || emptyText;
  return block;
};

const renderAssignmentSummary = (container, assignmentData) => {
  const fragment = document.createDocumentFragment();

  const addSection = (title, content, options = {}) => {
    const section = document.createElement('details');
    section.className = 'summary-card nested-disclosure';
    section.open = Boolean(options.open);

    const heading = document.createElement('summary');
    heading.textContent = title;
    section.appendChild(heading);

    if (typeof content === 'string') {
      section.appendChild(createTextBlock(content));
    } else {
      section.appendChild(content);
    }

    fragment.appendChild(section);
  };

  const taskList = document.createElement('dl');
  taskList.className = 'compact-list';
  [
    [MoodliaCorrectorI18n.t('Curso'), assignmentData.courseName || MoodliaCorrectorI18n.t('No detectado')],
    [MoodliaCorrectorI18n.t('Tarea'), assignmentData.assignmentTitle || MoodliaCorrectorI18n.t('No detectada')],
    [MoodliaCorrectorI18n.t('Alumno/a'), assignmentData.studentName || MoodliaCorrectorI18n.t('No detectado')],
    [MoodliaCorrectorI18n.t('Corrección'), gradingModeParts(assignmentData).join(' · ')],
    [
      MoodliaCorrectorI18n.t('Descripción'),
      assignmentData.assignmentDescriptionLink?.url
        ? assignmentData.assignmentDescriptionLink.url
        : MoodliaCorrectorI18n.t('No detectada'),
    ],
    [MoodliaCorrectorI18n.t('Puntuación máxima'), assignmentData.maxScore ?? MoodliaCorrectorI18n.t('No detectada')],
  ].forEach(([label, value]) => {
    const row = document.createElement('div');
    const term = document.createElement('dt');
    const description = document.createElement('dd');
    term.textContent = label;
    description.textContent = String(value);
    row.append(term, description);
    taskList.appendChild(row);
  });

  addSection(MoodliaCorrectorI18n.t('Contexto de la tarea'), taskList);
  const controlsList = document.createElement('dl');
  controlsList.className = 'compact-list';
  const gradingControls = assignmentData.gradingControls || {};
  [
    [
      MoodliaCorrectorI18n.t('Niveles de rúbrica'),
      assignmentData.rubric.length
        ? MoodliaCorrectorI18n.message`${gradingControls.rubricCriteriaWithLevelControls || 0} de ${assignmentData.rubric.length} criterios se pueden seleccionar`
        : MoodliaCorrectorI18n.t('No se han detectado controles de rúbrica'),
    ],
    [
      MoodliaCorrectorI18n.t('Comentarios por criterio'),
      assignmentData.rubric.length
        ? MoodliaCorrectorI18n.message`${gradingControls.rubricCriteriaWithCommentBoxes || 0} de ${assignmentData.rubric.length} cajas de comentario detectadas`
        : MoodliaCorrectorI18n.t('No se han detectado comentarios por criterio'),
    ],
    [
      MoodliaCorrectorI18n.t('Comentario final'),
      gradingControls.finalFeedback ? MoodliaCorrectorI18n.message`Detectado (${gradingControls.finalFeedbackType})` : MoodliaCorrectorI18n.t('No detectado'),
    ],
    [MoodliaCorrectorI18n.t('Campo de nota'), gradingControls.grade ? MoodliaCorrectorI18n.message`Detectado (${gradingControls.gradeType})` : MoodliaCorrectorI18n.t('No detectado')],
  ].forEach(([label, value]) => {
    const row = document.createElement('div');
    const term = document.createElement('dt');
    const description = document.createElement('dd');
    term.textContent = label;
    description.textContent = value;
    row.append(term, description);
    controlsList.appendChild(row);
  });
  addSection(MoodliaCorrectorI18n.t('Controles de corrección'), controlsList);
  addSection(
    assignmentData.linkedAssignmentDescription?.text ? MoodliaCorrectorI18n.t('Descripción enlazada de la tarea') : MoodliaCorrectorI18n.t('Instrucciones'),
    assignmentData.assignmentPrompt ||
      assignmentData.linkedAssignmentDescription?.error ||
      MoodliaCorrectorI18n.t('No detectado'),
  );
  addSection(MoodliaCorrectorI18n.t('Material de referencia del enunciado (no es trabajo del alumno)'), createAssignmentFileList(assignmentData.assignmentFiles), { open: true });
  addSection(
    MoodliaCorrectorI18n.t('Texto de entrega en línea'),
    assignmentData.submissionText || MoodliaCorrectorI18n.t('No se ha detectado texto de entrega en línea.'),
  );

  const files = document.createElement('ul');
  files.className = 'plain-list';
  if (assignmentData.submissionFiles.length === 0) {
    const item = document.createElement('li');
    item.textContent = MoodliaCorrectorI18n.t('No se han detectado archivos entregados.');
    files.appendChild(item);
  } else {
    for (const file of assignmentData.submissionFiles) {
      const item = document.createElement('li');
      const link = document.createElement('a');
      link.href = file.url;
      link.target = '_blank';
      link.rel = 'noreferrer';
      link.textContent = file.name;
      item.appendChild(link);
      files.appendChild(item);
    }
  }
  addSection(MoodliaCorrectorI18n.t('Archivos entregados'), files);

  const rubric = document.createElement('div');
  rubric.className = 'rubric-list';
  if (assignmentData.rubric.length === 0) {
    rubric.appendChild(createTextBlock('', MoodliaCorrectorI18n.t('No se ha detectado rúbrica.')));
  } else {
    for (const criterion of assignmentData.rubric) {
      const item = document.createElement('details');
      item.className = 'rubric-item';
      const title = document.createElement('summary');
      title.textContent = criterion.description || criterion.id;
      const controls = document.createElement('p');
      controls.textContent = MoodliaCorrectorI18n.message`Niveles: ${criterion.controls?.levelSelection ? MoodliaCorrectorI18n.t('seleccionables') : MoodliaCorrectorI18n.t('no seleccionables')} · Comentario: ${
        criterion.controls?.criterionComment ? MoodliaCorrectorI18n.message`detectado (${criterion.controls.criterionCommentType})` : MoodliaCorrectorI18n.t('no detectado')
      }`;
      const levels = document.createElement('ol');
      levels.className = 'level-list';

      if (criterion.levels.length === 0) {
        const level = document.createElement('li');
        level.textContent = MoodliaCorrectorI18n.t('No se han detectado niveles.');
        levels.appendChild(level);
      } else {
        for (const levelData of criterion.levels) {
          const level = document.createElement('li');
          const status = levelData.selectable ? MoodliaCorrectorI18n.t('seleccionable') : MoodliaCorrectorI18n.t('detectado');
          level.textContent = `${levelData.text || MoodliaCorrectorI18n.message`Nivel ${levelData.index + 1}`} (${status})`;
          levels.appendChild(level);
        }
      }

      item.append(title, controls, levels);
      rubric.appendChild(item);
    }
  }
  addSection(MoodliaCorrectorI18n.t('Rúbrica'), rubric);

  if (assignmentData.gradingGuide?.length > 0) {
    const guide = document.createElement('div');
    guide.className = 'rubric-list';

    for (const criterion of assignmentData.gradingGuide) {
      const item = document.createElement('details');
      item.className = 'rubric-item';
      const title = document.createElement('summary');
      title.textContent = criterion.shortName || criterion.description || criterion.id;
      const score = document.createElement('p');
      score.textContent = criterion.maxScore !== null && criterion.maxScore !== undefined ?MoodliaCorrectorI18n.message`Puntuación máxima: ${criterion.maxScore}` : MoodliaCorrectorI18n.t('No se ha detectado puntuación');
      item.append(title, score);
      guide.appendChild(item);
    }

    addSection(MoodliaCorrectorI18n.t('Guía de evaluación'), guide);
  }

  container.replaceChildren(fragment);
};

const createPanelStyles = () => {
  const style = document.createElement('style');
  style.textContent = `
    :host {
      all: initial;
      --mca-accent: #1f4fa0;
      --mca-accent-strong: #163a78;
      --mca-accent-soft: #eef2f8;
      --mca-ink: #172033;
      --mca-muted: #4a5568;
      --mca-line: #e1e6ed;
      --mca-field: #cdd5df;
      --mca-ground: #f4f6f9;
      --mca-tile: #f7f9fb;
      --mca-ok: #1f8a4c;
      --mca-ok-ink: #14532d;
      --mca-ok-soft: #e8f5ec;
      --mca-warn: #b45309;
      --mca-warn-ink: #6b3500;
      --mca-warn-soft: #fdf3e1;
      color: var(--mca-ink);
      font-family: Inter, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      font-size: 13px;
      line-height: 1.45;
    }

    button, select, textarea, input { font: inherit; }
    [hidden] { display: none !important; }
    button:focus-visible, textarea:focus-visible, select:focus-visible, input:focus-visible, [tabindex]:focus-visible {
      outline: 2px solid var(--mca-accent);
      outline-offset: 2px;
    }
    button { border: 0; border-radius: 8px; cursor: pointer; color: inherit; background: transparent; }
    svg { display: block; }

    /* The launcher is hidden while the side panel is open. */
    :host([data-panel-open="true"]) .floating-button { display: none; }
    .floating-button {
      position: fixed;
      left: 18px;
      bottom: 18px;
      z-index: 2147483646;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 48px;
      height: 48px;
      padding: 0;
      border-radius: 12px;
      background: var(--mca-accent);
      box-shadow: 0 10px 24px rgba(20, 33, 61, 0.22);
    }
    .floating-button svg { width: 32px; height: 32px; }

    .panel {
      position: fixed;
      top: 0;
      right: 0;
      z-index: 2147483645;
      display: grid;
      grid-template-rows: auto 1fr auto;
      width: clamp(${PANEL_MIN_WIDTH}px, var(--mca-panel-size, ${PANEL_WIDTH}px), ${PANEL_MAX_WIDTH}px);
      max-width: 100vw;
      box-sizing: border-box;
      height: 100vh;
      height: 100dvh;
      background: var(--mca-ground);
      border-left: 1px solid #d5dbe3;
      transform: translateX(100%);
      transition: transform 180ms ease;
    }
    .panel[data-open="true"] { transform: none; }

    /* Screen sizes. Wide screens: the panel sits beside Moodle and its left edge can be
       dragged. Medium screens: it opens over Moodle with a dimmed backdrop, so Moodle keeps
       its width. Narrow screens: it fills the screen and "Ver Moodle" returns to the form. */
    .resize-handle { position: absolute; top: 0; bottom: 0; left: -4px; z-index: 3; width: 8px; cursor: col-resize; touch-action: none; }
    .resize-handle:hover, .resize-handle:focus-visible { background: rgba(31, 79, 160, 0.25); outline: none; }
    .panel-scrim { display: none; position: fixed; inset: 0; z-index: 2147483644; background: rgba(23, 32, 51, 0.35); }
    .panel-tools .sheet-back { display: none; }
    @media (max-width: 1279px) {
      .panel { width: min(${PANEL_WIDTH}px, 100vw); box-shadow: -16px 0 40px rgba(20, 33, 61, 0.2); }
      .panel[data-open="true"] + .panel-scrim { display: block; }
      .resize-handle { display: none; }
    }
    @media (max-width: 899px) {
      .panel { width: 100vw; border-left: 0; }
      .panel-scrim, .panel[data-open="true"] + .panel-scrim { display: none; }
      .panel-tools .sheet-back { display: inline-flex; min-height: 36px; padding: 0 12px; }
      .panel-tools .close-button { display: none; }
    }

    /* Header: product, tools, the graded student and the AI in use. */
    .header {
      display: grid;
      gap: 8px;
      padding: 10px 10px 10px 14px;
      background: #fff;
      border-bottom: 1px solid var(--mca-line);
    }
    .header-top { position: relative; display: flex; align-items: center; gap: 8px; }
    .brand-mark {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
      width: 26px;
      height: 26px;
    }
    .brand-mark svg { width: 26px; height: 26px; }
    .title { flex-grow: 1; margin: 0; font-size: 14px; font-weight: 700; }
    .panel-tools { display: flex; gap: 2px; }
    .icon-button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 36px;
      height: 36px;
      color: var(--mca-muted);
    }
    .icon-button:hover, .icon-button[aria-expanded="true"] { background: var(--mca-accent-soft); color: var(--mca-accent-strong); }
    .icon-button svg { width: 18px; height: 18px; }
    .more-menu {
      position: absolute;
      top: 40px;
      right: 0;
      z-index: 5;
      display: grid;
      min-width: 220px;
      padding: 6px;
      border: 1px solid var(--mca-line);
      border-radius: 10px;
      background: #fff;
      box-shadow: 0 12px 28px rgba(20, 33, 61, 0.16);
    }
    .more-menu button { min-height: 44px; padding: 0 12px; text-align: left; font-weight: 500; }
    .more-menu button:hover { background: var(--mca-accent-soft); }

    /* The graded student on the left, the AI in use on the right. */
    .header-context { display: flex; align-items: center; gap: 10px; }
    .panel-context { flex: 1; min-width: 0; display: grid; }
    .panel-context p { margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .panel-context p:empty { display: none; }
    .context-assignment { color: var(--mca-muted); font-size: 12px; }
    .context-student { font-size: 13px; font-weight: 600; }
    .context-student .context-attempt { color: var(--mca-muted); font-weight: 400; }
    .ai-chip {
      display: inline-flex;
      flex: none;
      align-items: center;
      gap: 6px;
      max-width: 45%;
      min-height: 30px;
      margin-left: auto;
      padding: 0 10px;
      border-radius: 999px;
      background: var(--mca-tile);
      border: 1px solid var(--mca-line);
      color: var(--mca-ink);
      font-size: 12px;
      font-weight: 600;
    }
    .ai-chip > span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ai-chip:hover, .ai-chip[aria-expanded="true"] { border-color: var(--mca-accent); }
    .ai-dot { flex-shrink: 0; width: 8px; height: 8px; border-radius: 50%; background: #8a94a3; }
    .ai-chip[data-state="ok"] { background: var(--mca-ok-soft); border-color: #cbe7d5; color: var(--mca-ok-ink); }
    .ai-chip[data-state="ok"] .ai-dot { background: var(--mca-ok); }
    .ai-chip[data-state="warn"] { background: var(--mca-warn-soft); border-color: #f1d9ae; color: var(--mca-warn-ink); }
    .ai-chip[data-state="warn"] .ai-dot { background: var(--mca-warn); }
    .auto-badge { flex: none; display: inline-flex; align-items: center; min-height: 24px; padding: 0 8px; border-radius: 999px; background: var(--mca-warn-soft); color: var(--mca-warn-ink); font-size: 11px; font-weight: 700; white-space: nowrap; }

    /* An error is shown at the top of the content, with what to do next. */
    .panel-alert { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 10px; align-items: start; margin: 0 0 8px; padding: 12px; border: 1px solid #f3c1bb; border-radius: 10px; background: #fdecea; color: #8a1c13; }
    .panel-alert-icon svg { width: 20px; height: 20px; }
    .panel-alert-title { margin: 0; font-weight: 700; }
    .panel-alert-message { margin: 2px 0 0; color: #5c140d; overflow-wrap: anywhere; white-space: pre-wrap; }
    .panel-alert-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
    .panel-alert-actions .action-button { min-height: 36px; }
    .panel-alert .icon-button { width: 32px; height: 32px; margin: -6px -6px 0 0; color: #8a1c13; }
    .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }

    /* Content: three collapsible steps, then the technical panes. An open criteria or
       result card takes the free height, so the panel fits without scrolling. */
    .content { display: flex; flex-direction: column; overflow: auto; padding: 10px; }
    .workflow { flex: 1 0 auto; display: flex; flex-direction: column; gap: 8px; }
    .workflow-card {
      display: grid;
      gap: 12px;
      padding: 12px;
      border: 1px solid var(--mca-line);
      border-radius: 10px;
      background: #fff;
    }
    .card { display: block; padding: 0; }
    .card > summary {
      display: flex;
      align-items: center;
      gap: 8px;
      min-height: 42px;
      padding: 0 12px;
      border-radius: 10px;
      list-style: none;
      cursor: pointer;
    }
    .card > summary::-webkit-details-marker { display: none; }
    .card > summary:hover { background: var(--mca-tile); }
    .card > summary h3 { flex: none; margin: 0; font-size: 13px; font-weight: 600; }
    .card-meta { flex: 1 1 0; min-width: 0; overflow: hidden; color: var(--mca-muted); font-size: 12px; text-align: right; text-overflow: ellipsis; white-space: nowrap; }
    .card-meta[data-attention="true"] { color: #b42318; font-weight: 600; }
    .card-chevron { flex: none; display: inline-flex; color: var(--mca-muted); transition: transform 140ms ease; }
    .card-chevron svg { width: 16px; height: 16px; }
    .card[open] > summary .card-chevron { transform: rotate(180deg); }
    .card-body { display: grid; gap: 8px; padding: 0 12px 12px; }
    .card.grow[open] { flex: 1 0 auto; display: flex; flex-direction: column; }
    .card.grow[open]::details-content { flex: 1 0 auto; display: flex; flex-direction: column; }
    .card.grow[open] > .card-body { flex: 1 0 auto; }
    .step-number {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
      width: 20px;
      height: 20px;
      border-radius: 50%;
      background: var(--mca-accent-soft);
      color: var(--mca-accent-strong);
      font-size: 11px;
      font-weight: 700;
    }
    .hint { margin: 0; color: var(--mca-muted); font-size: 12px; }
    [data-extra-files-summary][data-empty="true"] { display: none; }

    .file-input { position: absolute; width: 1px; height: 1px; opacity: 0; overflow: hidden; }
    .add-files {
      position: relative;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-height: 32px;
      padding: 0 10px;
      border: 1px dashed #b7c2d0;
      border-radius: 7px;
      color: var(--mca-accent);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .add-files:hover { background: var(--mca-accent-soft); }
    .add-files:focus-within { outline: 2px solid var(--mca-accent); outline-offset: 2px; }
    .add-files svg { width: 14px; height: 14px; }

    .instruction-fields { display: flex; flex-direction: column; gap: 8px; }
    .scope-tabs {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 2px;
      padding: 3px;
      border-radius: 8px;
      background: #eef1f5;
    }
    .scope-tabs button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      min-height: 30px;
      padding: 0 6px;
      border-radius: 6px;
      color: var(--mca-muted);
      font-weight: 500;
    }
    .scope-tabs button[aria-selected="true"] { background: #fff; color: var(--mca-accent-strong); font-weight: 600; box-shadow: 0 1px 2px rgba(23, 32, 51, 0.12); }
    .scope-dot { display: none; width: 6px; height: 6px; border-radius: 50%; background: var(--mca-accent); }
    .scope-tabs button[data-filled="true"] .scope-dot { display: inline-block; }
    .scope-panel { flex: 1 0 auto; display: flex; flex-direction: column; gap: 6px; }
    .scope-legend { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mca-muted); font-size: 12px; }
    .scope-legend .scope-dot { display: inline-block; }
    .instruction-fields textarea {
      flex: 1 0 auto;
      min-height: 72px;
      box-sizing: border-box;
      padding: 8px 10px;
      border-color: var(--mca-field);
      border-radius: 8px;
      font: inherit;
      font-size: 13px;
      white-space: pre-wrap;
      resize: none;
    }

    /* Progress while a correction runs. */
    .progress-card { gap: 12px; padding: 14px; }
    .progress-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
    .progress-heading { display: grid; gap: 2px; min-width: 0; }
    .progress-eyebrow { margin: 0; color: var(--mca-accent); font-size: 11px; font-weight: 800; letter-spacing: 0.08em; text-transform: uppercase; }
    .progress-card h3 { margin: 0; font-size: 16px; font-weight: 700; line-height: 1.25; }
    .progress-sub { margin: 0; color: var(--mca-muted); font-size: 12px; overflow-wrap: anywhere; }
    .progress-sub:empty { display: none; }
    .progress-clock { display: grid; justify-items: end; flex: none; margin: 0; color: var(--mca-muted); font-size: 11px; }
    .progress-clock [data-progress-elapsed] { color: var(--mca-ink); font-size: 24px; font-weight: 700; line-height: 1; font-variant-numeric: tabular-nums; }
    .progress-track { display: grid; gap: 6px; }
    .progress-segments { display: grid; gap: 3px; }
    .progress-segment { position: relative; height: 8px; overflow: hidden; background: #e6ebf2; }
    .progress-segment:first-child { border-radius: 4px 0 0 4px; }
    .progress-segment:last-child { border-radius: 0 4px 4px 0; }
    .progress-segment:only-child { border-radius: 4px; }
    .progress-segment > span { display: block; width: 0; height: 100%; background: var(--mca-accent); transition: width 400ms ease; }
    .progress-segment[data-state="done"] > span { width: 100%; }
    .progress-segment[data-state="writing"] { background: #dbe4f3; }
    .progress-segment[data-state="writing"] > span { background: repeating-linear-gradient(135deg, var(--mca-accent) 0 6px, #3a69bd 6px 12px); }
    .progress-segment[data-state="reading"], .progress-segment[data-state="preparing"] { background: #dbe4f3; }
    .progress-segment[data-state="reading"]::after, .progress-segment[data-state="preparing"]::after {
      content: ""; position: absolute; inset: 0 auto 0 0; width: 40%;
      background: linear-gradient(90deg, rgba(31, 79, 160, 0), rgba(31, 79, 160, 0.55), rgba(31, 79, 160, 0));
      animation: mca-sweep 1.6s ease-in-out infinite;
    }
    @keyframes mca-sweep { from { transform: translateX(-100%); } to { transform: translateX(250%); } }
    @keyframes mca-pulse { 0%, 100% { box-shadow: 0 0 0 2px rgba(31, 79, 160, 0.18); } 50% { box-shadow: 0 0 0 6px rgba(31, 79, 160, 0.06); } }
    .progress-labels { display: grid; gap: 3px; color: var(--mca-muted); font-size: 11px; font-variant-numeric: tabular-nums; }
    .progress-labels span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .progress-labels strong { color: var(--mca-ink); font-weight: 600; }
    .progress-labels [data-state="active"] strong { color: var(--mca-accent); }
    .progress-labels [data-state="pending"] strong { color: var(--mca-muted); font-weight: 500; }
    .progress-phases { display: flex; flex-wrap: wrap; gap: 6px; }
    .progress-phase { display: inline-flex; align-items: center; gap: 6px; min-height: 26px; padding: 0 10px; border: 1px solid var(--mca-line); border-radius: 999px; background: var(--mca-tile); color: var(--mca-muted); font-size: 12px; font-variant-numeric: tabular-nums; }
    .progress-phase .phase-mark { width: 8px; height: 8px; border-radius: 50%; background: #b7c2d0; }
    .progress-phase[data-state="active"] { border-color: #c9d6ec; background: var(--mca-accent-soft); color: var(--mca-accent-strong); font-weight: 600; }
    .progress-phase[data-state="active"] .phase-mark { background: var(--mca-accent); animation: mca-pulse 1.4s ease-in-out infinite; }
    .progress-phase[data-state="done"] .phase-mark { background: var(--mca-ok); }
    .progress-phase[data-state="pending"] { border-style: dashed; background: transparent; }
    .progress-waiting, .progress-speed { display: grid; gap: 10px; padding: 12px; border-radius: 10px; background: var(--mca-tile); }
    .progress-waiting p { margin: 0; line-height: 1.5; }
    .progress-compare { display: grid; gap: 4px; }
    .progress-compare p { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 2px 10px; color: var(--mca-muted); font-size: 11px; font-variant-numeric: tabular-nums; }
    .progress-compare-track { height: 6px; border-radius: 999px; background: #e6ebf2; overflow: hidden; }
    .progress-compare-track > span { display: block; height: 100%; border-radius: inherit; background: #8fa9d6; transition: width 400ms ease; }
    .progress-speed { grid-template-columns: minmax(0, 1fr) auto; align-items: end; }
    .progress-speed p, .progress-tiles p { display: grid; gap: 2px; margin: 0; }
    .progress-speed svg { width: 150px; max-width: 100%; height: 46px; }
    .progress-label { color: var(--mca-muted); font-size: 11px; font-weight: 600; }
    .progress-speed .progress-label { text-transform: uppercase; letter-spacing: 0.04em; }
    .progress-big { font-size: 28px; font-weight: 700; line-height: 1.05; font-variant-numeric: tabular-nums; }
    .progress-value { font-size: 18px; font-weight: 700; font-variant-numeric: tabular-nums; }
    .progress-unit { color: var(--mca-muted); font-size: 12px; font-weight: 500; }
    .progress-note { color: var(--mca-muted); font-size: 11px; }
    .progress-tiles { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
    .progress-tiles p { padding: 10px 12px; border: 1px solid var(--mca-line); border-radius: 10px; }
    .progress-foot { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 4px 10px; margin: 0; padding-top: 10px; border-top: 1px solid #edf0f5; color: var(--mca-muted); font-size: 12px; font-variant-numeric: tabular-nums; }
    .progress-foot strong { color: var(--mca-ink); }
    .progress-foot:has(> :empty + :empty) { display: none; }
    .progress-hint { margin: 0; padding: 8px 10px; border-radius: 8px; background: var(--mca-tile); color: var(--mca-muted); font-size: 12px; }
    .progress-hint[data-slow="true"] { background: var(--mca-warn-soft); color: var(--mca-warn-ink); }
    @media (prefers-reduced-motion: reduce) {
      .progress-segment::after, .progress-phase .phase-mark { animation: none !important; }
    }
    /* The summary of a finished correction, above the result. */
    .result-run { border: 1px solid #cbe7d5; border-radius: 10px; background: #f3faf5; }
    .result-run > summary { display: flex; align-items: center; gap: 8px; min-height: 40px; padding: 0 12px; color: var(--mca-ok-ink); font-size: 12px; cursor: pointer; list-style: none; font-variant-numeric: tabular-nums; }
    .result-run > summary::-webkit-details-marker { display: none; }
    .result-run > summary svg { flex: none; width: 16px; height: 16px; }
    .result-run ol { display: grid; gap: 6px; margin: 0; padding: 0 12px 12px 34px; color: var(--mca-ink); font-size: 12px; font-variant-numeric: tabular-nums; white-space: normal; }

    /* Result. */
    [data-result] { display: grid; gap: 10px; overflow-wrap: anywhere; color: #2d3748; }
    [data-result] p { margin: 0; white-space: pre-wrap; }
    .result-score { color: var(--mca-accent); font-size: 22px; font-weight: 700; line-height: 1.2; }
    .result-feedback { font-size: 13px; line-height: 1.55; }
    .result-criterion { padding: 10px 12px; border-radius: 8px; background: var(--mca-tile); font-size: 12px; color: var(--mca-muted); }
    .result-criterion strong { color: var(--mca-ink); font-size: 13px; }
    .result-level { display: block; margin-top: 4px; color: var(--mca-accent-strong); font-weight: 600; }
    .result-warning { padding: 10px 12px; border-radius: 8px; background: var(--mca-warn-soft); color: var(--mca-warn-ink); }
    .result-warning-title { margin: 0 0 4px; font-weight: 600; }
    .result-warning ul { margin: 0; padding-left: 18px; white-space: normal; }
    .result-note { color: var(--mca-muted); font-size: 12px; }

    /* Technical panes: AI settings, correction JSON, data and diagnostics. */
    .technical-pane { display: grid; gap: 14px; }
    .pane-header { display: flex; align-items: center; gap: 4px; margin: -6px 0 0 -10px; }
    .pane-header h3 { margin: 0; font-size: 16px; font-weight: 700; }
    .section { display: grid; gap: 8px; }
    .section-title { margin: 0; color: var(--mca-muted); font-size: 11px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; }
    .field-stack, .runtime-card {
      display: grid;
      gap: 10px;
      padding: 14px;
      border: 1px solid var(--mca-line);
      border-radius: 12px;
      background: #fff;
    }
    .field-stack label { color: #2d3748; font-weight: 600; }
    .field-stack textarea.code-input { min-height: 210px; font: 12px/1.45 ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", monospace; white-space: pre; }
    .json-actions { display: grid; gap: 8px; }

    .ai-mode-switch {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 4px;
      padding: 4px;
      border-radius: 10px;
      background: #eef1f5;
    }
    .ai-mode-switch .action-button { min-height: 36px; border-radius: 7px; background: #fff; color: var(--mca-ink); box-shadow: 0 1px 2px rgba(23, 32, 51, 0.12); }
    .ai-mode-switch .action-button.secondary { background: transparent; color: var(--mca-muted); box-shadow: none; font-weight: 500; }
    .ai-mode-switch .action-button, .ai-mode-switch .action-button.secondary { border: 0; }
    .ai-mode-switch .action-button:hover { background: #fff; color: var(--mca-ink); }
    .ai-mode-switch .action-button.secondary:hover { background: rgba(255, 255, 255, 0.6); color: var(--mca-ink); }
    [data-ai-simple] { display: grid; gap: 12px; }
    .runtime-state { margin: 0; color: var(--mca-muted); font-size: 12px; overflow-wrap: anywhere; }
    .runtime-row { display: grid; gap: 4px; }
    .runtime-row label { color: #2d3748; font-size: 12px; font-weight: 600; }
    .runtime-row input[type="search"], select {
      width: 100%;
      min-width: 0;
      min-height: 40px;
      box-sizing: border-box;
      padding: 0 10px;
      border: 1px solid var(--mca-field);
      border-radius: 8px;
      background: #fff;
      color: var(--mca-ink);
    }
    .runtime-cost { margin: 0; color: var(--mca-muted); font-size: 12px; overflow-wrap: anywhere; }
    .runtime-capability { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; margin: 0; color: var(--mca-muted); font-size: 12px; }
    .capability-chip { padding: 1px 8px; border-radius: 999px; font-weight: 700; }
    .runtime-capability[data-vision="true"] .capability-chip { background: var(--mca-ok-soft); color: var(--mca-ok-ink); }
    .runtime-capability[data-vision="false"] .capability-chip { background: var(--mca-warn-soft); color: var(--mca-warn-ink); }
    .auto-correct-setting { gap: 6px; }
    .runtime-actions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }

    .action-button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      min-height: 40px;
      padding: 0 12px;
      border-radius: 10px;
      background: var(--mca-accent);
      color: #fff;
      font-weight: 600;
    }
    .action-button:hover { background: var(--mca-accent-strong); }
    .action-button.secondary { border: 1px solid var(--mca-field); background: #fff; color: var(--mca-ink); }
    .action-button.secondary:hover { background: var(--mca-tile); }
    .action-button.full-width { width: 100%; }
    .action-button:disabled { cursor: not-allowed; border-color: transparent; background: #8b96a6; color: #f2f4f7; }
    .action-button svg { width: 18px; height: 18px; }

    .diagnostics {
      display: grid;
      gap: 5px;
      max-height: 160px;
      overflow: auto;
      padding: 10px;
      border: 1px solid var(--mca-line);
      border-radius: 8px;
      background: #fff;
      color: #273244;
      font: 11px/1.4 ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", monospace;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .diagnostic-entry { padding-bottom: 5px; border-bottom: 1px solid #edf0f5; }
    .diagnostics-summary { display: grid; gap: 6px; padding: 10px 12px; border: 1px solid var(--mca-line); border-radius: 8px; background: #fff; font-size: 12px; }
    .diagnostics-summary p { margin: 0; font-weight: 600; }
    .diagnostics-summary ol { display: grid; gap: 4px; margin: 0; padding-left: 18px; overflow-wrap: anywhere; }
    .detected-list { display: grid; gap: 0; margin: 0; padding: 4px 14px; border: 1px solid var(--mca-line); border-radius: 12px; background: #fff; }
    .detected-list div { display: grid; grid-template-columns: 130px 1fr; gap: 8px; padding: 8px 0; border-bottom: 1px solid #edf0f5; }
    .detected-list div:last-child { border-bottom: 0; }
    .detected-list dt { color: var(--mca-muted); font-weight: 500; }
    .detected-list dd { margin: 0; overflow-wrap: anywhere; }

    /* Assignment summary (Data and diagnostics). */
    .supervision { border: 1px solid var(--mca-line); border-radius: 12px; background: #fff; overflow: hidden; }
    .supervision > summary { display: grid; gap: 2px; padding: 12px 14px; cursor: pointer; font-weight: 600; list-style: none; }
    .supervision > summary::-webkit-details-marker,
    .nested-disclosure > summary::-webkit-details-marker,
    .rubric-item > summary::-webkit-details-marker { display: none; }
    .supervision > summary::after,
    .nested-disclosure > summary::after,
    .rubric-item > summary::after { content: "+"; justify-self: end; margin-top: -20px; color: var(--mca-muted); font-weight: 700; }
    .supervision[open] > summary::after,
    .nested-disclosure[open] > summary::after,
    .rubric-item[open] > summary::after { content: "-"; }
    .supervision-note { margin: 0; color: var(--mca-muted); font-size: 12px; font-weight: 400; }
    .supervision-body { display: grid; gap: 10px; padding: 0 14px 14px; }
    .summary-card { display: grid; gap: 7px; padding: 0; border: 1px solid var(--mca-line); border-radius: 8px; background: #fff; }
    .summary-card > summary, .rubric-item > summary { cursor: pointer; margin: 0; padding: 10px 12px; font-size: 13px; font-weight: 600; }
    .summary-card > :not(summary), .rubric-item > :not(summary) { margin: 0 12px 12px; }
    .text-block { max-height: 180px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; color: #273244; }
    .compact-list { display: grid; gap: 6px; margin: 0; }
    .compact-list div { display: grid; grid-template-columns: 80px 1fr; gap: 8px; }
    .compact-list dt { color: var(--mca-muted); font-weight: 500; }
    .compact-list dd { margin: 0; overflow-wrap: anywhere; }
    .plain-list { display: grid; gap: 5px; margin: 0; padding-left: 18px; overflow-wrap: anywhere; }
    .plain-list a { color: var(--mca-accent); text-decoration: underline; overflow-wrap: anywhere; }
    .rubric-list { display: grid; gap: 8px; }
    .rubric-item { display: grid; gap: 4px; border: 1px solid #e8ecf3; border-radius: 8px; background: var(--mca-tile); }
    .rubric-item p { margin: 0; color: var(--mca-muted); }
    .level-list { display: grid; gap: 5px; margin: 0; padding-left: 18px; }
    .level-list li { color: #273244; overflow-wrap: anywhere; }

    textarea {
      width: 100%;
      min-height: 220px;
      padding: 10px;
      border: 1px solid var(--mca-field);
      border-radius: 8px;
      resize: vertical;
      background: #fff;
      color: var(--mca-ink);
      font: 12px/1.45 ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", monospace;
      box-sizing: border-box;
      white-space: pre;
    }

    /* Footer: the one main action. */
    .footer {
      display: grid;
      gap: 6px;
      padding: 10px 12px 12px;
      background: #fff;
      border-top: 1px solid var(--mca-line);
    }
    .footer-status { margin: 0; color: #365075; font-size: 12px; font-weight: 500; overflow-wrap: anywhere; }
    .footer-status:empty { display: none; }
    .footer-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px 10px; }
    .footer-toggle { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; min-height: 32px; color: #2d3748; font-size: 12px; cursor: pointer; }
    .footer-toggle input { flex: none; width: 16px; height: 16px; margin: 0; accent-color: var(--mca-accent); }
    .footer .action-button { flex: none; min-height: 40px; padding: 0 16px; font-size: 13.5px; white-space: nowrap; }
    .footer-note { flex: 1 1 160px; min-width: 0; margin: 0; color: var(--mca-muted); font-size: 11.5px; }

    /* Short screens (a laptop at 768 px): tighter header, cards and footer. */
    @media (max-height: 800px) {
      .header { gap: 4px; padding-block: 6px; }
      .panel-context { display: flex; align-items: baseline; gap: 8px; }
      .context-student { flex: none; max-width: 60%; }
      .context-assignment { order: 2; flex: 1 1 0; min-width: 0; }
      .content { padding: 8px; }
      .workflow { gap: 6px; }
      .card > summary { min-height: 36px; }
      .instruction-fields textarea { min-height: 56px; }
      .progress-card { gap: 10px; }
      .progress-steps li { padding: 4px 0; }
      .footer { gap: 4px; padding: 8px 12px; }
    }
  `;
  return style;
};

const ensurePageLayoutStyle = () => {
  if (document.getElementById(PAGE_STYLE_ID)) {
    return;
  }

  const style = document.createElement('style');
  style.id = PAGE_STYLE_ID;
  style.textContent = `
    @media (min-width: 1280px) {
    html.mca-panel-open {
      overflow-x: hidden !important;
    }

    html.mca-panel-open body {
      width: calc(100% - var(--mca-panel-width, ${PANEL_WIDTH}px)) !important;
      max-width: calc(100% - var(--mca-panel-width, ${PANEL_WIDTH}px)) !important;
      min-width: 0 !important;
      min-height: 100vh;
      box-sizing: border-box !important;
      transform: translateX(0) !important;
      margin-left: 0 !important;
      margin-right: 0 !important;
      overflow-x: auto !important;
    }

    html.mca-panel-open #page,
    html.mca-panel-open #page-wrapper,
    html.mca-panel-open .drawer-toggles,
    html.mca-panel-open [data-region="drawer"] {
      max-width: 100% !important;
    }
    }
  `;
  document.documentElement.appendChild(style);
};

// Store installations close the panel's shadow roots, so Moodle page scripts cannot read the
// criteria, the AI output or the settings frame. Unpacked development and test builds keep them
// open for automated browser checks. The extension keeps its own references to both roots.
const shadowRoots = new WeakMap();
const shadowMode = 'update_url' in chrome.runtime.getManifest() ? 'closed' : 'open';
const attachPanelShadow = (host) => {
  const root = host.attachShadow({ mode: shadowMode });
  shadowRoots.set(host, root);
  return root;
};
const shadowOf = (host) => (host && shadowRoots.get(host)) || host?.shadowRoot || null;

const createFloatingButton = () => {
  if (document.getElementById(FLOATING_BUTTON_ID)) {
    return;
  }

  const host = document.createElement('div');
  host.id = FLOATING_BUTTON_ID;
  const shadow = attachPanelShadow(host);
  shadow.appendChild(createPanelStyles());

  const button = document.createElement('button');
  button.className = 'floating-button';
  button.type = 'button';
  button.title = MoodliaCorrectorI18n.t('Abrir Corrector de Moodle');
  button.setAttribute('aria-label', MoodliaCorrectorI18n.t('Abrir Corrector de Moodle'));
  button.innerHTML = ICON_SVG;
  button.addEventListener('click', openPanel);

  shadow.appendChild(button);
  document.documentElement.appendChild(host);
};

const renderCorrectionResult = (correction) => {
  const container = getPanelElements().result;
  const parsed = correction?.parsed;
  container.replaceChildren();
  if (!parsed) {
    container.textContent = MoodliaCorrectorI18n.t('Aquí verás la nota propuesta y el comentario de la corrección.');
    return;
  }
  setCardLayout('result');
  // What the correction took: one line, and the detail of each model call when opened.
  const run = correction.runSummary;
  if (run?.calls?.length) {
    const { message, plural } = MoodliaCorrectorI18n;
    const sent = run.calls.reduce((sum, call) => sum + (Number(call.sent) || 0), 0);
    const received = run.calls.reduce((sum, call) => sum + (Number(call.received) || 0), 0);
    const writeMs = run.calls.reduce((sum, call) => sum + (Number(call.writeMs) || 0), 0);
    const details = document.createElement('details');
    details.className = 'result-run';
    details.dataset.resultRun = 'true';
    const summary = document.createElement('summary');
    summary.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5 9-10"/></svg>';
    const line = document.createElement('span');
    line.textContent = [
      message`Hecho en ${formatDuration(run.totalMs)}`,
      plural(run.calls.length, '$1 llamada', '$1 llamadas'),
      message`${formatCount(sent)} tokens enviados`,
      message`${formatCount(received)} recibidos`,
      ...(writeMs > 0 && received ? [message`${formatSpeed(received * 1000 / writeMs)} tokens/s`] : []),
    ].join(' · ');
    summary.appendChild(line);
    const list = document.createElement('ol');
    for (const call of run.calls) {
      const item = document.createElement('li');
      const name = document.createElement('strong');
      name.textContent = call.label;
      const parts = [` · ${formatDuration(call.durationMs)}`];
      if (Number.isFinite(call.readMs) && Number.isFinite(call.writeMs)) parts.push(` — ${message`leyó ${formatDuration(call.readMs)}, escribió ${formatDuration(call.writeMs)}`}`);
      parts.push(` · ${formatCount(call.sent)} → ${formatCount(call.received)}`);
      if (Number.isFinite(call.speed)) parts.push(` · ${message`${formatSpeed(call.speed)} tokens/s`}`);
      item.append(name, parts.join(''));
      list.appendChild(item);
    }
    details.append(summary, list);
    container.appendChild(details);
  }
  if (typeof parsed.score === 'number') {
    const score = document.createElement('p');
    score.className = 'result-score';
    score.textContent = MoodliaCorrectorI18n.message`Nota propuesta: ${parsed.score}${parsed.maxScore !== null && parsed.maxScore !== undefined ? ` / ${parsed.maxScore}` : ''}`;
    container.appendChild(score);
  }
  if (typeof parsed.scaleGrade === 'string' && parsed.scaleGrade) {
    const scale = document.createElement('p');
    scale.className = 'result-score';
    scale.textContent = MoodliaCorrectorI18n.message`Nota de escala propuesta: ${parsed.scaleGrade}`;
    container.appendChild(scale);
  }
  const guideScores = Array.isArray(parsed.guideScores) ? parsed.guideScores : [];
  const guideCriteria = guideScores.map(entry => currentAssignmentData?.gradingGuide?.find(item => item.id === entry?.criterionId) || null);
  if (guideScores.length && guideScores.every(entry => Number.isFinite(Number(entry?.score)) && entry?.score !== null)) {
    const total = document.createElement('p');
    total.className = 'result-score';
    const sum = guideScores.reduce((value, entry) => value + Number(entry.score), 0);
    const maximum = guideCriteria.every(criterion => Number.isFinite(Number(criterion?.maxScore)) && criterion?.maxScore !== null)
      ? guideCriteria.reduce((value, criterion) => value + Number(criterion.maxScore), 0) : null;
    total.textContent = MoodliaCorrectorI18n.message`Guía de evaluación: ${Math.round(sum * 100) / 100}${maximum !== null ? ` / ${Math.round(maximum * 100) / 100}` : ''}`;
    container.appendChild(total);
  }
  // Student work that addresses the AI is shown first, as untrusted text.
  if (Array.isArray(correction.evidenceWarnings) && correction.evidenceWarnings.length) {
    const warning = document.createElement('div');
    warning.className = 'result-warning';
    warning.setAttribute('role', 'alert');
    const heading = document.createElement('p');
    heading.className = 'result-warning-title';
    heading.textContent = MoodliaCorrectorI18n.t('La entrega contiene texto dirigido a la IA; revisa la nota con cuidado:');
    const list = document.createElement('ul');
    for (const item of correction.evidenceWarnings.slice(0, 10)) {
      const entry = document.createElement('li');
      const source = String(item?.source || '').slice(0, 200);
      const excerpt = String(item?.excerpt || '').slice(0, 300);
      entry.textContent = source ? `${source === 'online text' ? MoodliaCorrectorI18n.t('texto en línea') : source}: «${excerpt}»` : `«${excerpt}»`;
      list.appendChild(entry);
    }
    warning.append(heading, list);
    container.prepend(warning);
  }
  const feedback = document.createElement('p');
  feedback.className = 'result-feedback';
  feedback.textContent = getFinalComment(parsed) || MoodliaCorrectorI18n.t('Sin comentario final.');
  container.appendChild(feedback);
  // Criterion name in bold, then its comment; the text reads "name: comment" as before.
  const appendCriterion = (name, text, levelText = '') => {
    const paragraph = document.createElement('p');
    paragraph.className = 'result-criterion';
    const title = document.createElement('strong');
    title.textContent = name;
    paragraph.append(title, `: ${text}`);
    // The level chosen in the rubric and its points, so the teacher can check it here.
    if (levelText) {
      const level = document.createElement('span');
      level.className = 'result-level';
      level.textContent = levelText;
      paragraph.appendChild(level);
    }
    container.appendChild(paragraph);
  };
  const describeLevel = (rubricCriterion, selection) => {
    const levels = rubricCriterion?.levels || [];
    const position = levels.findIndex((level, index) => (level.index ?? index) === selection?.levelIndex);
    if (position < 0) return '';
    const level = levels[position];
    const score = Number(level.score);
    const parts = [MoodliaCorrectorI18n.message`Nivel ${position + 1} de ${levels.length}`];
    if (level.score !== null && level.score !== undefined && Number.isFinite(score)) parts.push(MoodliaCorrectorI18n.plural(score, '$1 punto', '$1 puntos'));
    const text = String(level.text || '').trim();
    return `${parts.join(' · ')}${text ? ` — ${text.length > 160 ? `${text.slice(0, 157)}...` : text}` : ''}`;
  };
  for (const [index, criterion] of (parsed.rubricSelections || []).entries()) {
    // Match by identity: selections can arrive in a different order than the rubric.
    const rubricCriterion = currentAssignmentData?.rubric?.find(item => item.id === criterion.criterionId);
    appendCriterion(rubricCriterion?.description || MoodliaCorrectorI18n.message`Criterio ${index + 1}`, criterion.criterionFeedback || '', describeLevel(rubricCriterion, criterion));
  }
  for (const [index, entry] of guideScores.entries()) {
    const criterion = guideCriteria[index];
    const name = criterion?.shortName || criterion?.description || MoodliaCorrectorI18n.message`Criterio ${index + 1}`;
    appendCriterion(`${name} (${entry?.score ?? '?'}${criterion?.maxScore !== null && criterion?.maxScore !== undefined ? ` / ${criterion.maxScore}` : ''})`, entry?.remark || '');
  }
  if (Number(correction.pseudonymized?.replacements) > 0) {
    const note = document.createElement('p');
    note.className = 'result-note';
    note.textContent = MoodliaCorrectorI18n.message`El nombre del alumno/a se ha sustituido en lo enviado a la IA (${MoodliaCorrectorI18n.plural(Number(correction.pseudonymized.replacements), '$1 aparición', '$1 apariciones')}).`;
    container.appendChild(note);
  }
};

const showCorrectionPlan = (text) => {
  const note = document.createElement('p');
  note.className = 'result-note';
  note.dataset.correctionPlan = 'true';
  note.textContent = text;
  getPanelElements().result.replaceChildren(note);
};

const PANEL_ICONS = {
  more: '<circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/>',
  close: '<path d="M18 6 6 18M6 6l12 12"/>',
  back: '<path d="m15 18-6-6 6-6"/>',
  add: '<path d="M12 5v14M5 12h14"/>',
  spark: '<path d="m12 3 1.9 5.8L20 10l-6.1 1.2L12 17l-1.9-5.8L4 10l6.1-1.2z"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  alert: '<path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/>',
};
const panelIcon = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${PANEL_ICONS[name]}</svg>`;
const CRITERIA_SCOPES = ['course', 'assignment', 'case'];

const setMoreMenuOpen = (panel, open) => {
  panel.querySelector('[data-more-menu]').hidden = !open;
  panel.querySelector('[data-more]').setAttribute('aria-expanded', String(open));
};

const showPanelTool = (panel, selected = '', restoreFocus = false) => {
  const previous = panel.dataset.activeTool || '';
  panel.dataset.activeTool = selected;
  setMoreMenuOpen(panel, false);
  panel.querySelector('[data-main-workflow]').hidden = Boolean(selected);
  for (const pane of panel.querySelectorAll('[data-tool-pane]')) pane.hidden = pane.dataset.toolPane !== selected;
  for (const button of panel.querySelectorAll('[data-tool]')) button.setAttribute('aria-expanded', String(button.dataset.tool === selected));
  panel.querySelector('.content').scrollTop = 0;
  if (selected) panel.querySelector(`[data-tool-pane="${selected}"] h3`).focus();
  // Tools in the closed "More options" menu return focus to the menu button.
  else if (restoreFocus && previous) (previous === 'settings' ? panel.querySelector('[data-tool="settings"]') : panel.querySelector('[data-more]')).focus();
};

// One criterion field is visible at a time; a dot marks the scopes that hold text.
const selectCriteriaScope = (panel, scope, focusTab = false) => {
  for (const tab of panel.querySelectorAll('[data-scope-tab]')) {
    const selected = tab.dataset.scopeTab === scope;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    if (selected && focusTab) tab.focus();
  }
  for (const pane of panel.querySelectorAll('[data-scope-panel]')) pane.hidden = pane.dataset.scopePanel !== scope;
};
const updateCriteriaTabs = () => {
  const { panel } = getPanelElements();
  for (const tab of panel.querySelectorAll('[data-scope-tab]')) {
    const field = panel.querySelector(`[data-scope-panel="${tab.dataset.scopeTab}"] textarea`);
    tab.dataset.filled = String(Boolean(field?.value.trim()));
  }
  // The dot on a tab means that scope holds saved criteria; say so once any dot shows.
  const filled = [...panel.querySelectorAll('[data-scope-tab]')].filter((tab) => tab.dataset.filled === 'true');
  panel.querySelector('[data-scope-legend]').hidden = filled.length === 0;
  for (const tab of panel.querySelectorAll('[data-scope-tab]')) {
    if (tab.dataset.filled === 'true') tab.setAttribute('aria-describedby', 'mca-scope-legend');
    else tab.removeAttribute('aria-describedby');
  }
};

const setPanelContext = (assignmentData) => {
  const { panel } = getPanelElements();
  const assignment = panel.querySelector('[data-context-assignment]');
  const student = panel.querySelector('[data-context-student]');
  assignment.textContent = assignmentData ? [assignmentData.assignmentTitle, assignmentData.courseName].filter(Boolean).join(' · ') : '';
  student.replaceChildren();
  if (assignmentData?.studentName) {
    const attempt = document.createElement('span');
    attempt.className = 'context-attempt';
    attempt.textContent = ` · ${MoodliaCorrectorI18n.message`Intento ${Number(getGradedAttemptNumber()) + 1}`}`;
    student.append(assignmentData.studentName, attempt);
  }
};

// The step cards open by moment: the criteria before correcting (with the evidence when a
// file needs attention), the result while and after correcting. The teacher can open or close
// any card at any time; the next moment applies its own layout again.
const setCardLayout = (layout) => {
  const { panel } = getPanelElements();
  const card = (name) => panel.querySelector(`[data-card="${name}"]`);
  const attention = panel.querySelector('[data-evidence-summary]').dataset.attention === 'true';
  card('evidence').open = layout === 'start' && attention;
  card('criteria').open = layout === 'start';
  card('result').open = layout !== 'start';
};

// Correction progress. Before the model calls: downloading and reading the files. Then one
// segment per model call (each evidence block, then the final grade), with the reading phase
// (the model reads the request and writes nothing) and the writing phase (tokens arrive) of the
// call in progress, its live speed, the tokens sent and received, and an approximate time left.
// Local models can take minutes per call, so the teacher always sees that the work is moving.
const PROGRESS_KIND_BY_REQUEST = { 'evidence-review': 'review', correction: 'correction', 'evidence-notes-condense': 'condense', 'schema-repair': 'repair' };
const PROGRESS_TITLES = { review: 'Revisando las evidencias', correction: 'Redactando la nota y el comentario', condense: 'Resumiendo las notas', repair: 'Completando la respuesta' };
// Expected answer sizes for the time estimate: block notes are asked for in at most 3,000
// characters; the grade grows with the number of criteria to comment on.
const PROGRESS_SAMPLE_LIMIT = 40;
const READ_RATE_STORAGE_KEY = 'mca.readRate';
let progressTimer = null;
let progressStartedAt = 0;
let progressStatusText = '';
let progressRun = null;
const formatDuration = (milliseconds) => {
  const seconds = Math.max(0, Math.round(Number(milliseconds) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};
const formatCount = (value) => Math.round(Number(value) || 0).toLocaleString(MoodliaCorrectorI18n.locale.replace('_', '-'));
const formatSpeed = (value) => Number(value).toLocaleString(MoodliaCorrectorI18n.locale.replace('_', '-'), { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const isLocalAiProvider = () => MoodliaCorrectorAiProviders[aiRuntimeStatus?.appConfig?.provider]?.allowHttp === true;
const expectedOutputTokens = (kind) => {
  if (kind === 'review') return 900;
  if (kind === 'condense') return 700;
  const criteria = (currentAssignmentData?.rubric?.length || 0) + (currentAssignmentData?.gradingGuide?.length || 0);
  return Math.min(2500, 250 + 120 * Math.max(1, criteria));
};
const segmentLabel = (segment, run) => {
  const { t, message } = MoodliaCorrectorI18n;
  if (segment.kind === 'review') return segment.extra ? t('Revisión extra') : message`Bloque ${segment.block}`;
  if (segment.kind === 'correction') return run.blocks > 1 ? t('Nota final') : t('Corrección');
  return t(segment.kind === 'condense' ? 'Resumen de notas' : 'Reparación');
};
// The footer status keeps counting seconds even while no event arrives during a long model call.
const refreshProgressStatus = () => {
  if (progressStatusText) setPanelStatus(`${progressStatusText} (${Math.round((Date.now() - progressStartedAt) / 1000)} s)`);
};
const activeSegment = () => (progressRun ? progressRun.segments[progressRun.active] : null);
const expectedReadMs = (segment) => {
  const rate = progressRun?.readRate;
  return rate && segment?.sent ? rate * segment.sent : null;
};
const estimateRemainingMs = () => {
  const run = progressRun;
  const segment = activeSegment();
  if (!run || !segment) return null;
  const done = run.segments.filter(item => item.state === 'done');
  const speeds = [...done.map(item => item.speed), segment.speed].filter(value => Number.isFinite(value) && value > 0);
  const speed = speeds.length ? speeds.reduce((sum, value) => sum + value, 0) / speeds.length : null;
  let current = null;
  if (segment.firstTokenAt && speed) current = Math.max(0, expectedOutputTokens(segment.kind) - segment.received) / speed * 1000;
  else if (!segment.firstTokenAt && speed && expectedReadMs(segment)) {
    current = Math.max(0, expectedReadMs(segment) - (Date.now() - segment.startedAt)) + expectedOutputTokens(segment.kind) / speed * 1000;
  }
  if (current === null) return null;
  const pending = run.segments.filter(item => item.state === 'pending');
  const average = done.length ? done.reduce((sum, item) => sum + item.durationMs, 0) / done.length
    : (Date.now() - segment.startedAt) + current;
  return current + pending.length * average;
};
const renderSparkline = (container, samples) => {
  const speeds = [];
  for (let index = 1; index < samples.length; index++) {
    const elapsed = samples[index].time - samples[index - 1].time;
    if (elapsed > 0) speeds.push((samples[index].received - samples[index - 1].received) * 1000 / elapsed);
  }
  const svg = container.querySelector('svg');
  svg.replaceChildren();
  if (speeds.length < 2) { svg.removeAttribute('aria-label'); return; }
  const width = 150;
  const height = 46;
  const max = Math.max(...speeds, 1);
  const min = Math.min(...speeds);
  const points = speeds.map((value, index) => `${Math.round(index * (width - 4) / (speeds.length - 1)) + 2},${Math.round(height - 4 - (value / max) * (height - 10))}`);
  const namespace = 'http://www.w3.org/2000/svg';
  const base = document.createElementNS(namespace, 'line');
  for (const [name, value] of Object.entries({ x1: 0, y1: height - 1, x2: width, y2: height - 1, stroke: '#e1e6ed' })) base.setAttribute(name, value);
  const line = document.createElementNS(namespace, 'polyline');
  for (const [name, value] of Object.entries({ points: points.join(' '), fill: 'none', stroke: '#1f4fa0', 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' })) line.setAttribute(name, value);
  const [lastX, lastY] = points.at(-1).split(',');
  const dot = document.createElementNS(namespace, 'circle');
  for (const [name, value] of Object.entries({ cx: lastX, cy: lastY, r: 3, fill: '#1f4fa0' })) dot.setAttribute(name, value);
  svg.append(base, line, dot);
  svg.setAttribute('aria-label', MoodliaCorrectorI18n.message`Velocidad reciente: entre ${formatSpeed(min)} y ${formatSpeed(max)} tokens/s`);
};
const renderProgress = () => {
  const run = progressRun;
  if (!run) return;
  const { t, message, plural } = MoodliaCorrectorI18n;
  const card = getPanelElements().panel.querySelector('[data-progress]');
  const field = (name) => card.querySelector(`[data-progress-${name}]`);
  const segment = activeSegment();
  const now = Date.now();
  field('elapsed').textContent = formatDuration(now - progressStartedAt);
  field('eyebrow').textContent = segment ? message`Corrigiendo · llamada ${run.active + 1} de ${run.segments.length}` : t('Corrigiendo');
  field('title').textContent = t(run.phase === 'apply' ? 'Rellenando el formulario de Moodle' : segment ? PROGRESS_TITLES[segment.kind] : 'Preparando los archivos');
  let sub = run.prepareText;
  if (run.phase === 'apply') sub = '';
  else if (segment) {
    const images = segment.images ? ` · ${plural(segment.images, '$1 imagen', '$1 imágenes')}` : '';
    sub = segment.kind === 'review' && !segment.extra ? `${message`Bloque ${segment.block} de ${run.blocks}`}${images}`
      : segment.kind === 'correction' && run.blocks > 1 ? t('A partir de las notas de cada bloque') : images.replace(/^ · /, '');
  }
  field('sub').textContent = sub;

  // One segment per model call; before the plan, one track for preparing the files.
  const bar = field('bar');
  const labels = field('labels');
  const segments = run.segments.length ? run.segments : [{ state: run.phase === 'apply' ? 'done' : 'preparing' }];
  if (bar.children.length !== segments.length) {
    bar.replaceChildren(...segments.map(() => { const item = document.createElement('span'); item.className = 'progress-segment'; item.append(document.createElement('span')); return item; }));
    bar.style.gridTemplateColumns = `repeat(${segments.length}, minmax(0, 1fr))`;
  }
  segments.forEach((item, index) => {
    const element = bar.children[index];
    element.dataset.state = item.state === 'active' ? (item.firstTokenAt ? 'writing' : 'reading') : item.state;
    const fraction = item.state === 'done' ? 1 : item.state === 'active' && item.firstTokenAt ? Math.min(0.95, item.received / expectedOutputTokens(item.kind)) : 0;
    element.firstChild.style.width = `${Math.round(fraction * 100)}%`;
  });
  const completed = run.segments.filter(item => item.state === 'done').length;
  bar.setAttribute('aria-valuenow', String(run.segments.length ? Math.round(completed * 100 / run.segments.length) : 0));
  bar.setAttribute('aria-valuetext', segment ? message`Llamada ${run.active + 1} de ${run.segments.length}` : t('Preparando los archivos'));
  // Labels under the segments while they fit; with many blocks the eyebrow already counts them.
  labels.hidden = !run.segments.length || run.segments.length > 4;
  if (!labels.hidden) {
    labels.style.gridTemplateColumns = bar.style.gridTemplateColumns;
    labels.replaceChildren(...run.segments.map((item) => {
      const label = document.createElement('span');
      const name = document.createElement('strong');
      name.textContent = segmentLabel(item, run);
      label.dataset.state = item.state;
      label.append(name, item.state === 'done' ? ` · ${formatDuration(item.durationMs)}` : item.state === 'active' ? ` · ${t('en curso')}` : '');
      return label;
    }));
  }

  // The call in progress: reading the request, then writing.
  const phases = field('phases');
  phases.hidden = !segment;
  if (segment) {
    const reading = phases.querySelector('[data-phase="read"]');
    const writing = phases.querySelector('[data-phase="write"]');
    const readMs = (segment.firstTokenAt || now) - segment.startedAt;
    reading.dataset.state = segment.firstTokenAt ? 'done' : 'active';
    reading.lastChild.textContent = segment.firstTokenAt ? message`Leyó la petición · ${formatDuration(readMs)}` : message`Leyendo la petición · ${formatDuration(readMs)}`;
    writing.dataset.state = segment.firstTokenAt ? 'active' : 'pending';
    writing.lastChild.textContent = segment.firstTokenAt ? message`Escribiendo · ${formatDuration(now - segment.firstTokenAt)}` : t('Escribir');
  }
  const waiting = field('waiting');
  waiting.hidden = !segment || Boolean(segment.firstTokenAt);
  let slow = false;
  if (!waiting.hidden) {
    field('waiting-text').textContent = segment.images
      ? message`El modelo está leyendo ~${formatCount(segment.sent)} tokens y ${plural(segment.images, '$1 imagen', '$1 imágenes')}. No escribe nada hasta terminar de leer.`
      : message`El modelo está leyendo ~${formatCount(segment.sent)} tokens. No escribe nada hasta terminar de leer.`;
    const expected = expectedReadMs(segment);
    const waited = now - segment.startedAt;
    const compare = field('compare');
    compare.hidden = !expected;
    if (expected) {
      field('compare-now').textContent = message`Espera ${formatDuration(waited)}`;
      field('compare-usual').textContent = message`Lo habitual con este modelo: ~${formatDuration(expected)}`;
      field('compare-fill').style.width = `${Math.min(100, Math.round(waited * 100 / expected))}%`;
      slow = waited > expected * 2 && waited > 20_000;
    }
  }
  const speed = field('speed');
  speed.hidden = !segment?.firstTokenAt;
  if (!speed.hidden) {
    field('speed-value').textContent = Number.isFinite(segment.speed) ? formatSpeed(segment.speed) : '…';
    renderSparkline(speed, segment.samples);
  }
  const tiles = field('tiles');
  tiles.hidden = !segment;
  if (segment) {
    field('received').textContent = segment.received ? formatCount(segment.received) : '—';
    // No unit next to the dash before the first token.
    field('received').nextElementSibling.hidden = !segment.received;
    field('received-note').textContent = segment.received ? t('en esta llamada') : t('aún nada');
    field('sent').textContent = `~${formatCount(segment.sent)}`;
    field('sent-note').textContent = segment.images ? plural(segment.images, '$1 imagen', '$1 imágenes') : t('solo texto');
  }
  const remaining = estimateRemainingMs();
  field('remaining').textContent = remaining === null ? ''
    : remaining < 60_000 ? t('Queda menos de 1 min (aproximado)') : message`Quedan ~${Math.ceil(remaining / 60_000)} min (aproximado)`;
  const totals = run.segments.reduce((sum, item) => ({ sent: sum.sent + (item.state === 'pending' ? 0 : item.sent), received: sum.received + item.received }), { sent: 0, received: 0 });
  // The total adds something once a call has finished; before that it repeats the tiles.
  field('totals').textContent = totals.sent && run.segments.some(item => item.state === 'done')
    ? message`Total: ${formatCount(totals.sent)} enviados · ${formatCount(totals.received)} recibidos` : '';
  field('hint').textContent = slow ? t('Tarda más del doble de lo habitual. Si sigue así, mira Datos y diagnóstico.')
    : t('Con un modelo local, cada llamada a la IA puede tardar varios minutos.');
  // Without a reference time from this model, say that a long wait is normal for local models.
  field('hint').hidden = !(slow || (isLocalAiProvider() && segment && !segment.firstTokenAt && field('compare').hidden));
  field('hint').dataset.slow = String(slow);
};
const saveReadRate = (segment) => {
  const model = aiRuntimeStatus?.appConfig?.model;
  if (!model || !segment.readMs || !segment.sent) return;
  const rate = segment.readMs / segment.sent;
  // A running average, so one unusual call does not set the reference alone.
  progressRun.readRate = progressRun.readRate ? progressRun.readRate * 0.5 + rate * 0.5 : rate;
  const stored = { ...(progressRun.storedRates || {}), [model]: progressRun.readRate };
  progressRun.storedRates = stored;
  void chrome.storage.local.set({ [READ_RATE_STORAGE_KEY]: stored }).catch(() => {});
};
const updateCorrectionProgress = (progress = {}, status = '') => {
  const run = progressRun;
  if (!run) return;
  const now = Date.now();
  if (progress.stage === 'download' || progress.stage === 'read' || progress.stage === 'model') {
    if (status) run.prepareText = status;
  } else if (progress.stage === 'plan') {
    run.blocks = Number(progress.blocks) || 1;
    run.segments = run.blocks > 1
      ? [...Array.from({ length: run.blocks }, (_, index) => ({ kind: 'review', block: index + 1 })), { kind: 'correction' }]
      : [{ kind: 'correction' }];
    run.segments = run.segments.map(item => ({ ...item, state: 'pending', sent: 0, received: 0, images: 0, samples: [] }));
    if (status) run.prepareText = status;
  } else if (progress.stage === 'request-start') {
    const kind = PROGRESS_KIND_BY_REQUEST[progress.requestStage] || 'correction';
    let index = run.segments.findIndex(item => item.state === 'pending' && item.kind === kind);
    if (index < 0) {
      // Extra calls (another review round, notes summary, a repair) are added where they run.
      const segment = { kind, extra: kind === 'review', state: 'pending', sent: 0, received: 0, images: 0, samples: [] };
      const before = run.segments.findIndex(item => item.state === 'pending');
      index = before < 0 ? run.segments.length : before;
      run.segments.splice(index, 0, segment);
    }
    run.active = index;
    Object.assign(run.segments[index], { state: 'active', startedAt: now, firstTokenAt: 0, sent: Number(progress.sentTokens) || 0,
      images: Number(progress.images) || 0, received: 0, speed: null, samples: [] });
  } else if (progress.stage === 'streaming') {
    const segment = activeSegment();
    if (!segment) return;
    if (!segment.firstTokenAt) segment.firstTokenAt = segment.startedAt + (Number(progress.waitedMs) || (now - segment.startedAt));
    segment.received = Number(progress.receivedTokens) || segment.received;
    if (Number.isFinite(progress.tokensPerSecond)) segment.speed = progress.tokensPerSecond;
    segment.samples.push({ time: now, received: segment.received });
    if (segment.samples.length > PROGRESS_SAMPLE_LIMIT) segment.samples.shift();
  } else if (progress.stage === 'request-done') {
    const segment = activeSegment();
    if (!segment) return;
    segment.state = 'done';
    segment.durationMs = Number(progress.elapsedMs) || (now - segment.startedAt);
    segment.readMs = segment.firstTokenAt ? segment.firstTokenAt - segment.startedAt : null;
    segment.writeMs = segment.firstTokenAt ? segment.durationMs - segment.readMs : null;
    segment.sent = Number(progress.promptTokens) || segment.sent;
    segment.received = Number(progress.outputTokens) || segment.received;
    if (Number.isFinite(progress.tokensPerSecond)) segment.speed = progress.tokensPerSecond;
    saveReadRate(segment);
    run.active = -1;
  } else if (progress.stage === 'apply') {
    run.phase = 'apply';
    run.active = -1;
  } else if (!status) return;
  renderProgress();
};
// What the correction took, kept with the result: total time, calls, tokens and speed.
const summarizeProgressRun = () => {
  if (!progressRun) return null;
  const calls = progressRun.segments.filter(item => item.state === 'done').map(item => ({
    label: segmentLabel(item, progressRun), durationMs: item.durationMs, readMs: item.readMs, writeMs: item.writeMs,
    sent: item.sent, received: item.received, speed: item.speed,
  }));
  return calls.length ? { totalMs: Date.now() - progressStartedAt, calls } : null;
};
const showCorrectionProgress = (visible) => {
  const { panel } = getPanelElements();
  const card = panel.querySelector('[data-progress]');
  card.hidden = !visible;
  clearInterval(progressTimer);
  progressTimer = null;
  progressStatusText = '';
  if (visible) panel.dataset.correcting = 'true';
  else delete panel.dataset.correcting;
  if (!visible) return;
  progressStartedAt = Date.now();
  progressRun = { phase: 'prepare', prepareText: MoodliaCorrectorI18n.t('Solicitando corrección a la IA...'), segments: [], active: -1, blocks: 1, readRate: null };
  const model = aiRuntimeStatus?.appConfig?.model;
  const run = progressRun;
  void chrome.storage.local.get(READ_RATE_STORAGE_KEY).then((stored) => {
    if (progressRun !== run) return;
    run.storedRates = stored[READ_RATE_STORAGE_KEY] || {};
    if (!run.readRate && model && Number.isFinite(run.storedRates[model])) run.readRate = run.storedRates[model];
  }).catch(() => {});
  card.querySelector('[data-progress-bar]').replaceChildren();
  setCardLayout('running');
  renderProgress();
  progressTimer = setInterval(() => { renderProgress(); refreshProgressStatus(); }, 1000);
};

const updateAiChip = () => {
  const { panel } = getPanelElements();
  const chip = panel.querySelector('[data-tool="settings"]');
  const label = chip.querySelector('[data-ai-chip-label]');
  const config = aiRuntimeStatus?.appConfig;
  const ready = Boolean(aiRuntimeStatus?.providers?.length && config?.configured && !config?.reason);
  chip.dataset.state = !aiRuntimeStatus ? 'unknown' : ready ? 'ok' : 'warn';
  label.textContent = ready && config?.model ? config.model : MoodliaCorrectorI18n.t('Configurar IA');
};

const createSidePanel = () => {
  const existing = document.getElementById(PANEL_ID);
  if (existing) {
    return existing;
  }

  const host = document.createElement('div');
  host.id = PANEL_ID;
  const shadow = attachPanelShadow(host);
  shadow.appendChild(createPanelStyles());

  const panel = document.createElement('aside');
  panel.className = 'panel';
  panel.dataset.open = 'false';
  panel.innerHTML = `
    <div class="resize-handle" data-resize role="separator" tabindex="0" aria-orientation="vertical" aria-label="Ancho del panel" title="Ancho del panel" aria-valuemin="${PANEL_MIN_WIDTH}" aria-valuemax="${PANEL_MAX_WIDTH}" aria-valuenow="${PANEL_WIDTH}"></div>
    <header class="header">
      <div class="header-top">
        <span class="brand-mark" aria-hidden="true">${ICON_SVG}</span>
        <h2 class="title">MoodlIA Corrector</h2>
        <nav class="panel-tools" aria-label="Herramientas del corrector">
          <button class="action-button secondary sheet-back" type="button" data-close>Ver Moodle</button>
          <button class="icon-button" type="button" data-more aria-label="Más opciones" title="Más opciones" aria-expanded="false" aria-controls="mca-more-menu">${panelIcon('more')}</button>
          <button class="icon-button close-button" type="button" data-close aria-label="Cerrar" title="Cerrar">${panelIcon('close')}</button>
        </nav>
        <div class="more-menu" id="mca-more-menu" data-more-menu hidden>
          <button type="button" data-tool="json" aria-controls="mca-tool-json" aria-expanded="false">JSON de corrección</button>
          <button type="button" data-tool="inspect" aria-controls="mca-tool-inspect" aria-expanded="false">Datos y diagnóstico</button>
        </div>
      </div>
      <div class="header-context">
        <div class="panel-context">
          <p class="context-assignment" data-context-assignment></p>
          <p class="context-student" data-context-student></p>
        </div>
        <span class="auto-badge" data-auto-badge title="La corrección automática está activada: cada alumno sin corregir se envía a la IA al abrirlo." hidden>Automática</span>
        <button class="ai-chip" type="button" data-tool="settings" data-state="unknown" aria-controls="mca-tool-settings" aria-expanded="false" title="Configuración de IA"><span class="ai-dot" aria-hidden="true"></span><span data-ai-chip-label>Configurar IA</span></button>
      </div>
    </header>
    <div class="content">
      <div class="panel-alert" data-alert role="alert" hidden>
        <span class="panel-alert-icon" aria-hidden="true">${panelIcon('alert')}</span>
        <div class="panel-alert-body">
          <p class="panel-alert-title" data-alert-title></p>
          <p class="panel-alert-message" data-alert-message></p>
          <div class="panel-alert-actions">
            <button class="action-button secondary" type="button" data-alert-retry>Reintentar</button>
            <button class="action-button secondary" type="button" data-alert-diagnostics>Ver diagnóstico</button>
          </div>
        </div>
        <button class="icon-button" type="button" data-alert-dismiss aria-label="Cerrar aviso" title="Cerrar aviso">${panelIcon('close')}</button>
      </div>
      <div class="workflow" data-main-workflow>
        <section class="workflow-card progress-card" data-progress aria-label="Progreso de la corrección" hidden>
          <div class="progress-head">
            <div class="progress-heading" aria-live="polite">
              <p class="progress-eyebrow" data-progress-eyebrow>Corrigiendo</p>
              <h3 data-progress-title></h3>
              <p class="progress-sub" data-progress-sub></p>
            </div>
            <p class="progress-clock"><span data-progress-elapsed>0:00</span><span>transcurrido</span></p>
          </div>
          <div class="progress-track">
            <div class="progress-segments" data-progress-bar role="progressbar" aria-label="Progreso de la corrección" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"></div>
            <div class="progress-labels" data-progress-labels aria-hidden="true" hidden></div>
          </div>
          <div class="progress-phases" data-progress-phases hidden>
            <span class="progress-phase" data-phase="read"><span class="phase-mark" aria-hidden="true"></span><span></span></span>
            <span class="progress-phase" data-phase="write"><span class="phase-mark" aria-hidden="true"></span><span></span></span>
          </div>
          <div class="progress-waiting" data-progress-waiting hidden>
            <p data-progress-waiting-text></p>
            <div class="progress-compare" data-progress-compare hidden>
              <p><span data-progress-compare-now></span><span data-progress-compare-usual></span></p>
              <div class="progress-compare-track"><span data-progress-compare-fill></span></div>
            </div>
          </div>
          <div class="progress-speed" data-progress-speed hidden>
            <p><span class="progress-label">Velocidad</span><span class="progress-big"><span data-progress-speed-value></span> <span class="progress-unit">tokens/s</span></span><span class="progress-note">media de esta llamada</span></p>
            <svg viewBox="0 0 150 46" width="150" height="46" role="img"></svg>
          </div>
          <div class="progress-tiles" data-progress-tiles hidden>
            <p><span class="progress-label">Recibidos</span><span class="progress-value"><span data-progress-received></span> <span class="progress-unit">tokens</span></span><span class="progress-note" data-progress-received-note></span></p>
            <p><span class="progress-label">Enviados</span><span class="progress-value"><span data-progress-sent></span> <span class="progress-unit">tokens</span></span><span class="progress-note" data-progress-sent-note></span></p>
          </div>
          <p class="progress-foot"><strong data-progress-remaining></strong><span data-progress-totals></span></p>
          <p class="progress-hint" data-progress-hint hidden></p>
        </section>
        <details class="workflow-card card" data-card="evidence">
          <summary><span class="step-number" aria-hidden="true">1</span><h3>Evidencias para la IA</h3><span class="card-meta" data-evidence-summary></span><span class="card-chevron">${panelIcon('chevron')}</span></summary>
          <div class="card-body">
            <div data-file-preview></div>
            <label class="add-files" data-add-files title="Hasta 20 MB por archivo y 40 MB en total.">${panelIcon('add')}<span>Añadir archivos de apoyo</span><input class="file-input" id="mca-extra-files" data-extra-files type="file" multiple /></label>
            <p class="hint" data-extra-files-summary>Sin archivos adicionales.</p>
          </div>
        </details>
        <details class="workflow-card card grow" data-card="criteria" open>
          <summary><span class="step-number" aria-hidden="true">2</span><h3>Criterio docente</h3><span class="card-meta">Se guarda automáticamente.</span><span class="card-chevron">${panelIcon('chevron')}</span></summary>
          <div class="card-body instruction-fields">
            <div class="scope-tabs" role="tablist" aria-label="Ámbito del criterio">
              <button type="button" role="tab" id="mca-tab-course" data-scope-tab="course" aria-controls="mca-scope-course" aria-selected="false" tabindex="-1" title="Para todas las tareas de este curso."><span>Curso</span><span class="scope-dot" aria-hidden="true"></span></button>
              <button type="button" role="tab" id="mca-tab-assignment" data-scope-tab="assignment" aria-controls="mca-scope-assignment" aria-selected="true" title="Para todos los alumnos de esta tarea."><span>Tarea</span><span class="scope-dot" aria-hidden="true"></span></button>
              <button type="button" role="tab" id="mca-tab-case" data-scope-tab="case" aria-controls="mca-scope-case" aria-selected="false" tabindex="-1" title="Para este alumno en todas las tareas."><span>Este alumno</span><span class="scope-dot" aria-hidden="true"></span></button>
            </div>
            <p class="scope-legend" id="mca-scope-legend" data-scope-legend hidden><span class="scope-dot" aria-hidden="true"></span><span>Tiene criterio guardado</span></p>
            <div class="scope-panel" role="tabpanel" id="mca-scope-course" data-scope-panel="course" aria-labelledby="mca-tab-course" hidden>
              <label class="sr-only" for="mca-course-instructions">Por curso</label>
              <textarea id="mca-course-instructions" data-course-instructions placeholder="Criterios generales del curso..."></textarea>
            </div>
            <div class="scope-panel" role="tabpanel" id="mca-scope-assignment" data-scope-panel="assignment" aria-labelledby="mca-tab-assignment">
              <label class="sr-only" for="mca-assignment-instructions">Por tarea</label>
              <textarea id="mca-assignment-instructions" data-assignment-instructions placeholder="Qué valorar en esta tarea..."></textarea>
              <button class="action-button secondary" type="button" data-recover-instructions hidden>Copiar instrucciones anteriores a esta tarea</button>
            </div>
            <div class="scope-panel" role="tabpanel" id="mca-scope-case" data-scope-panel="case" aria-labelledby="mca-tab-case" hidden>
              <label class="sr-only" for="mca-extra-instructions">Por caso concreto</label>
              <textarea id="mca-extra-instructions" data-extra-instructions placeholder="Ej.: valora especialmente la claridad de las actividades, penaliza si no hay evidencias del uso de IA..."></textarea>
            </div>
          </div>
        </details>
        <details class="workflow-card card grow" data-card="result">
          <summary><span class="step-number" aria-hidden="true">3</span><h3>Resultado</h3><span class="card-meta" data-grading-mode>Modo: pendiente de detectar</span><span class="card-chevron">${panelIcon('chevron')}</span></summary>
          <div class="card-body"><div data-result aria-live="polite">Aquí verás la nota propuesta y el comentario de la corrección.</div></div>
        </details>
      </div>
      <section class="technical-pane" id="mca-tool-settings" data-tool-pane="settings" aria-labelledby="mca-tool-title-settings" hidden>
        <div class="pane-header"><button class="icon-button" type="button" data-tool-back aria-label="Volver a la corrección" title="Volver a la corrección">${panelIcon('back')}</button><h3 id="mca-tool-title-settings" tabindex="-1">Configuración de IA</h3></div>
        <div class="runtime-card">
          <div class="ai-mode-switch" role="group" aria-label="Modo de configuración de IA">
            <button class="action-button" type="button" data-ai-mode="simple" aria-pressed="true">Simple</button>
            <button class="action-button secondary" type="button" data-ai-mode="advanced" aria-pressed="false">Avanzado</button>
          </div>
          <p class="runtime-state" data-runtime-state role="status" aria-live="polite">Comprobando la IA...</p>
          <div data-ai-simple>
            <div class="runtime-row">
              <label for="mca-provider">Proveedor</label>
              <select id="mca-provider" data-provider></select>
            </div>
            <div class="runtime-row">
              <label for="mca-model-search">Buscar modelos</label>
              <input id="mca-model-search" data-model-search type="search" placeholder="Nombre, parámetros o cuantización" aria-controls="mca-model" />
            </div>
            <div class="runtime-row">
              <label for="mca-model">Modelo</label>
              <select id="mca-model" data-model></select>
            </div>
            <p class="runtime-cost" data-runtime-cost hidden></p>
            <p class="runtime-capability" data-model-capability hidden><span class="capability-chip" data-capability-chip></span><span data-capability-text></span></p>
            <div class="runtime-actions">
              <button class="action-button secondary" type="button" data-runtime-refresh>Actualizar IA</button>
              <button class="action-button secondary" type="button" data-runtime-options>Probar conexión</button>
            </div>
          </div>
          <div data-ai-advanced hidden></div>
        </div>
        <div class="runtime-card auto-correct-setting">
          <label class="footer-toggle"><input type="checkbox" data-auto-correct aria-describedby="mca-auto-correct-help"><span>Corregir al pasar al siguiente alumno</span></label>
          <p class="hint" id="mca-auto-correct-help">Al abrir un alumno sin corregir, su trabajo se envía a la IA sin pulsar el botón.</p>
        </div>
      </section>
      <section class="technical-pane" id="mca-tool-json" data-tool-pane="json" aria-labelledby="mca-tool-title-json" hidden>
        <div class="pane-header"><button class="icon-button" type="button" data-tool-back aria-label="Volver a la corrección" title="Volver a la corrección">${panelIcon('back')}</button><h3 id="mca-tool-title-json" tabindex="-1">JSON de corrección</h3></div>
        <section class="section">
          <h4 class="section-title">JSON externo</h4>
          <div class="field-stack">
            <label for="mca-correction-json">JSON de corrección</label>
            <textarea id="mca-correction-json" class="code-input" data-external-correction spellcheck="false" placeholder='{"finalComment":"Comentario final...","score":null,"maxScore":null,"rubricSelections":[{"criterionNumber":1,"levelIndex":3,"criterionFeedback":"Comentario del criterio..."}]}'></textarea>
            <p class="hint">Formato recomendado: finalComment y rubricSelections con criterionNumber, levelIndex y criterionFeedback. No hace falta conocer los ids de Moodle.</p>
            <div class="json-actions">
              <button class="action-button full-width" type="button" data-apply-correction>Aplicar JSON a Moodle</button>
            </div>
          </div>
        </section>
        <section class="section">
          <h4 class="section-title">Sugerencia de IA</h4>
          <textarea data-correction spellcheck="false" aria-label="JSON de la sugerencia de IA"></textarea>
        </section>
      </section>
      <section class="technical-pane" id="mca-tool-inspect" data-tool-pane="inspect" aria-labelledby="mca-tool-title-inspect" hidden>
        <div class="pane-header"><button class="icon-button" type="button" data-tool-back aria-label="Volver a la corrección" title="Volver a la corrección">${panelIcon('back')}</button><h3 id="mca-tool-title-inspect" tabindex="-1">Datos y diagnóstico</h3></div>
        <section class="section">
          <h4 class="section-title">Detectado</h4>
          <dl class="detected-list" data-detected-list></dl>
        </section>
        <section class="section">
          <h4 class="section-title">Información usada para corregir</h4>
          <div data-assignment></div>
        </section>
        <section class="section">
          <h4 class="section-title">Diagnóstico</h4>
          <div class="diagnostics-summary" data-diagnostics-summary hidden></div>
          <div class="diagnostics" data-diagnostics></div>
        </section>
      </section>
    </div>
    <footer class="footer">
      <p class="footer-status" data-status role="status" aria-live="polite">Listo.</p>
      <div class="footer-actions">
        <p class="footer-note" id="mca-footer-note">Revisa antes de guardar. La extensión no envía el formulario.</p>
        <button class="action-button" type="button" data-correct aria-describedby="mca-footer-note">${panelIcon('spark')}<span>Corregir con IA</span></button>
        <button class="action-button secondary" type="button" data-cancel-correction hidden style="display:none">Cancelar</button>
      </div>
    </footer>
  `;

  MoodliaCorrectorI18n.localize(panel);

  for (const button of panel.querySelectorAll('[data-close]')) button.addEventListener('click', closePanel);
  panel.querySelector('[data-more]').addEventListener('click', () => {
    const open = panel.querySelector('[data-more-menu]').hidden;
    setMoreMenuOpen(panel, open);
    if (open) panel.querySelector('[data-more-menu] button').focus();
  });
  for (const button of panel.querySelectorAll('[data-tool]')) {
    button.addEventListener('click', () => showPanelTool(panel, panel.dataset.activeTool === button.dataset.tool ? '' : button.dataset.tool));
  }
  for (const button of panel.querySelectorAll('[data-tool-back]')) button.addEventListener('click', () => showPanelTool(panel, '', true));
  panel.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (!panel.querySelector('[data-more-menu]').hidden) {
      event.preventDefault();
      event.stopPropagation();
      setMoreMenuOpen(panel, false);
      panel.querySelector('[data-more]').focus();
    } else if (panel.dataset.activeTool) {
      event.preventDefault();
      event.stopPropagation();
      showPanelTool(panel, '', true);
    } else if (window.matchMedia(PANEL_OVERLAY_QUERY).matches) {
      // Over Moodle (medium and narrow screens), Escape closes the panel like the backdrop does.
      event.preventDefault();
      event.stopPropagation();
      closePanel();
    }
  });

  // Wide screens: drag the left edge, or use the arrow keys on it, to change the panel width.
  const applyPanelWidth = (width) => {
    const value = Math.round(Math.min(PANEL_MAX_WIDTH, Math.max(PANEL_MIN_WIDTH, Number(width) || PANEL_WIDTH)));
    host.style.setProperty('--mca-panel-size', `${value}px`);
    document.documentElement.style.setProperty('--mca-panel-width', `${value}px`);
    panel.querySelector('[data-resize]').setAttribute('aria-valuenow', String(value));
    return value;
  };
  const savePanelWidth = (width) => void chrome.storage.local.set({ [PANEL_WIDTH_STORAGE_KEY]: width }).catch(() => {});
  void chrome.storage.local.get(PANEL_WIDTH_STORAGE_KEY).then(stored => { if (stored[PANEL_WIDTH_STORAGE_KEY]) applyPanelWidth(stored[PANEL_WIDTH_STORAGE_KEY]); }).catch(() => {});
  const resizeHandle = panel.querySelector('[data-resize]');
  resizeHandle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    resizeHandle.setPointerCapture(event.pointerId);
    const bodyTransition = document.body?.style.transition;
    if (document.body) document.body.style.transition = 'none';
    let width = Number(resizeHandle.getAttribute('aria-valuenow')) || PANEL_WIDTH;
    const move = (moveEvent) => { width = applyPanelWidth(window.innerWidth - moveEvent.clientX); };
    const stop = () => {
      resizeHandle.removeEventListener('pointermove', move);
      resizeHandle.removeEventListener('pointerup', stop);
      resizeHandle.removeEventListener('pointercancel', stop);
      if (document.body) document.body.style.transition = bodyTransition;
      savePanelWidth(width);
    };
    resizeHandle.addEventListener('pointermove', move);
    resizeHandle.addEventListener('pointerup', stop);
    resizeHandle.addEventListener('pointercancel', stop);
  });
  resizeHandle.addEventListener('keydown', (event) => {
    const current = Number(resizeHandle.getAttribute('aria-valuenow')) || PANEL_WIDTH;
    const next = { ArrowLeft: current + 16, ArrowRight: current - 16, Home: PANEL_MAX_WIDTH, End: PANEL_MIN_WIDTH }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    savePanelWidth(applyPanelWidth(next));
  });

  panel.querySelector('[data-alert-retry]').addEventListener('click', (event) => {
    if (!event.isTrusted) return;
    const retry = panelAlertRetry;
    hidePanelAlert();
    retry?.();
  });
  panel.querySelector('[data-alert-diagnostics]').addEventListener('click', () => {
    showPanelTool(panel, 'inspect');
    void refreshDiagnostics();
  });
  panel.querySelector('[data-alert-dismiss]').addEventListener('click', () => hidePanelAlert());
  panel.addEventListener('click', (event) => {
    if (!event.composedPath().some(node => node?.dataset && ('more' in node.dataset || 'moreMenu' in node.dataset))) setMoreMenuOpen(panel, false);
  });

  const tabs = [...panel.querySelectorAll('[data-scope-tab]')];
  for (const tab of tabs) {
    tab.addEventListener('click', () => selectCriteriaScope(panel, tab.dataset.scopeTab));
    tab.addEventListener('keydown', (event) => {
      const offset = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
      if (!offset) return;
      event.preventDefault();
      const next = tabs[(tabs.indexOf(tab) + offset + tabs.length) % tabs.length];
      selectCriteriaScope(panel, next.dataset.scopeTab, true);
    });
  }
  for (const field of panel.querySelectorAll('.scope-panel textarea')) field.addEventListener('input', updateCriteriaTabs);

  // Moodle page scripts can reach the panel in development builds and can dispatch synthetic
  // events: actions that send work to the AI or write grades require a real teacher input.
  panel.querySelector('[data-correct]').addEventListener('click', (event) => {
    if (event.isTrusted) void requestCorrectionFromPanel().catch(error => setPanelStatus(error.message || String(error)));
  });
  panel.querySelector('[data-cancel-correction]').addEventListener('click', () => void cancelCorrectionFromPage().catch((error) => setPanelStatus(error.message)));
  const autoCorrect = panel.querySelector('[data-auto-correct]');
  // While automatic correction is on, the header says so: it sends work without a click.
  const updateAutoBadge = () => { panel.querySelector('[data-auto-badge]').hidden = !autoCorrectEnabled; };
  void chrome.storage.local.get(AUTO_CORRECT_STORAGE_KEY).then(stored => { autoCorrectEnabled = stored[AUTO_CORRECT_STORAGE_KEY] === true; autoCorrect.checked = autoCorrectEnabled; updateAutoBadge(); }).catch(() => {});
  autoCorrect.addEventListener('change', (event) => {
    if (!event.isTrusted) { autoCorrect.checked = autoCorrectEnabled; return; }
    autoCorrectEnabled = autoCorrect.checked;
    updateAutoBadge();
    if (!autoCorrectEnabled) { pendingAutoCorrectKey = null; runningAutoCorrectKey = null; }
    void chrome.storage.local.set({ [AUTO_CORRECT_STORAGE_KEY]: autoCorrectEnabled }).catch(() => {});
  });
  panel.querySelector('[data-apply-correction]').addEventListener('click', (event) => {
    if (!event.isTrusted) return;
    void applyCorrectionFromPanel().catch(error => {
      setPanelStatus(error.message || String(error));
      showPanelAlert('No se ha podido aplicar el JSON', error.message || String(error));
      addPanelDiagnostic('manualCorrection.error', { message: error.message || String(error) });
    });
  });
  panel.querySelector('[data-runtime-refresh]').addEventListener('click', () => void refreshAiRuntimeStatus());
  panel.querySelector('[data-runtime-options]').addEventListener('click', () => void testPanelAiConnection());
  for (const button of panel.querySelectorAll('[data-ai-mode]')) button.addEventListener('click', () => void setAiSettingsMode(button.dataset.aiMode).catch(error => setPanelStatus(error.message)));
  panel.querySelector('[data-provider]').addEventListener('change', () => void saveAiRuntimeSelection(true));
  panel.querySelector('[data-model-search]').addEventListener('input', () => renderAiRuntimeControls());
  panel.querySelector('[data-model]').addEventListener('change', () => void saveAiRuntimeSelection(false));
  panel.querySelector('[data-extra-files]').addEventListener('change', () => {
    if (currentCorrection) currentCorrection.skippedFiles = (currentCorrection.skippedFiles || []).filter(file => file.role !== 'teacher-additional');
    updateExtraFilesSummary();
  });

  // The backdrop behind the panel when it covers Moodle; a click on it closes the panel.
  const scrim = document.createElement('div');
  scrim.className = 'panel-scrim';
  scrim.setAttribute('aria-hidden', 'true');
  scrim.addEventListener('click', closePanel);
  shadow.appendChild(panel);
  shadow.appendChild(scrim);
  document.documentElement.appendChild(host);
  return host;
};

const getPanelElements = () => {
  const host = createSidePanel();
  const root = shadowOf(host);
  return {
    panel: root.querySelector('.panel'),
    status: root.querySelector('[data-status]'),
    gradingMode: root.querySelector('[data-grading-mode]'),
    detectedList: root.querySelector('[data-detected-list]'),
    assignment: root.querySelector('[data-assignment]'),
    externalCorrection: root.querySelector('[data-external-correction]'),
    correction: root.querySelector('[data-correction]'),
    result: root.querySelector('[data-result]'),
    correctButton: root.querySelector('[data-correct]'),
    cancelButton: root.querySelector('[data-cancel-correction]'),
    applyCorrectionButton: root.querySelector('[data-apply-correction]'),
    extraInstructions: root.querySelector('[data-extra-instructions]'),
    courseInstructions: root.querySelector('[data-course-instructions]'),
    assignmentInstructions: root.querySelector('[data-assignment-instructions]'),
    recoverInstructions: root.querySelector('[data-recover-instructions]'),
    extraFiles: root.querySelector('[data-extra-files]'),
    extraFilesSummary: root.querySelector('[data-extra-files-summary]'),
    filePreview: root.querySelector('[data-file-preview]'),
    addFiles: root.querySelector('[data-add-files]'),
    evidenceSummary: root.querySelector('[data-evidence-summary]'),
    provider: root.querySelector('[data-provider]'),
    model: root.querySelector('[data-model]'),
    runtimeState: root.querySelector('[data-runtime-state]'),
    runtimeCost: root.querySelector('[data-runtime-cost]'),
    diagnostics: root.querySelector('[data-diagnostics]'),
  };
};

const setPanelStatus = (message) => {
  getPanelElements().status.textContent = MoodliaCorrectorI18n.t(message);
};

// Errors appear at the top of the panel with what to do next, not only in the footer status.
let panelAlertRetry = null;
const showPanelAlert = (title, message, retry = null) => {
  const { panel } = getPanelElements();
  const alert = panel.querySelector('[data-alert]');
  alert.querySelector('[data-alert-title]').textContent = MoodliaCorrectorI18n.t(title);
  alert.querySelector('[data-alert-message]').textContent = MoodliaCorrectorI18n.t(String(message || ''));
  panelAlertRetry = retry;
  alert.querySelector('[data-alert-retry]').hidden = !retry;
  alert.hidden = false;
  panel.querySelector('.content').scrollTop = 0;
};
const hidePanelAlert = () => {
  const alert = getPanelElements().panel.querySelector('[data-alert]');
  alert.hidden = true;
  panelAlertRetry = null;
};

const addPanelDiagnostic = (stage, detail = {}) => {
  const { diagnostics } = getPanelElements();
  const entry = document.createElement('div');
  entry.className = 'diagnostic-entry';
  entry.textContent = `${new Date().toLocaleTimeString()} ${stage} ${JSON.stringify(detail)}`;
  diagnostics.prepend(entry);

  while (diagnostics.children.length > 20) {
    diagnostics.lastElementChild?.remove();
  }
};

// Which evidence files are sent. Each file has a check box; supported files start checked.
// A ZIP archive is listed once per student (downloaded by the service worker, or read from
// the teacher's added file) and each of its files is chosen separately.
const fileSelection = new Map();
const archiveListings = new Map();
const evidenceSelection = {
  key: (role, file, index) => role === 'teacher-additional'
    ? `${role}|${index}|${file.name || ''}|${file.size ?? file.sizeBytes ?? ''}`
    : `${role}|${file.id || file.url || file.name || index}`,
  checked: (key, fallback) => fileSelection.has(key) ? fileSelection.get(key) : fallback,
  set: (key, value) => { fileSelection.set(key, Boolean(value)); },
  archive: key => archiveListings.get(key),
  load: (key, file, role) => { if (!archiveListings.has(key)) void loadArchiveListing(key, file, role); },
  changed: () => updateExtraFilesSummary(),
};
const loadArchiveListing = (key, file, role) => {
  const studentKey = currentStudentKey();
  const promise = (async () => {
    let request;
    if (role === 'teacher-additional') {
      if (file.size > MoodliaCorrectorAttachmentSupport.MAX_ATTACHMENT_BYTES) throw new Error('The ZIP exceeds the 20 MB limit.');
      request = { name: file.name, base64Data: MoodliaCorrectorAttachmentSupport.bytesToBase64(await file.arrayBuffer()) };
    } else {
      // The role decides which Moodle file areas the service worker may download.
      request = { id: file.id, name: file.name, originalName: file.originalName, url: file.url, role };
    }
    const response = await sendBackgroundMessage({ type: 'mca.listArchive', pageUrl: location.href, file: request });
    if (!response?.ok) throw new Error(response?.error || 'The ZIP archive could not be opened.');
    return response.entries;
  })().then(
    entries => ({ state: 'ready', entries }),
    error => ({ state: 'error', error: error.message || String(error) }),
  ).then((listing) => {
    // A listing that arrives after the teacher moved to another student is dropped.
    if (archiveListings.get(key)?.promise !== promise || currentStudentKey() !== studentKey) return listing;
    archiveListings.set(key, listing);
    if (listing.state === 'error') addPanelDiagnostic('archive.list.error', { message: listing.error });
    updateExtraFilesSummary();
    return listing;
  });
  archiveListings.set(key, { state: 'loading', promise });
  return promise;
};
// The files to send for one role, and the ones the teacher left out.
const applyEvidenceSelection = (list = [], role, excluded) => {
  const kept = [];
  for (const [index, file] of list.entries()) {
    const key = evidenceSelection.key(role, file, index);
    if (MoodliaCorrectorFilePreview.isArchive(file)) {
      const listing = archiveListings.get(key);
      // An archive that could not be listed is sent as is and reported as unsupported.
      if (listing?.state !== 'ready') { kept.push(file); continue; }
      const supported = listing.entries.filter(entry => entry.supported);
      const paths = supported.filter(entry => evidenceSelection.checked(`${key}::${entry.path}`, entry.selectedByDefault !== false)).map(entry => entry.path);
      for (const entry of supported) if (!paths.includes(entry.path)) excluded.push({ role, name: `${file.originalName || file.name}/${entry.path}` });
      // Files the student submitted that cannot be read, and an archive with no files at all, are
      // still reported, so the AI never mistakes them for work that was not submitted.
      for (const entry of listing.entries) if (!entry.supported) excluded.push({ role, name: `${file.originalName || file.name}/${entry.path}`, unreadable: true });
      if (!listing.entries.length) excluded.push({ role, name: file.originalName || file.name, unreadable: true });
      if (paths.length) kept.push({ ...file, archiveEntries: paths });
      continue;
    }
    if (MoodliaCorrectorAttachmentSupport.assess(file).supported !== false && !evidenceSelection.checked(key, true)) {
      excluded.push({ role, name: file.originalName || file.name });
      continue;
    }
    kept.push(file);
  }
  return kept;
};

const updateExtraFilesSummary = () => {
  const { panel, extraFiles, extraFilesSummary, filePreview, addFiles, evidenceSummary } = getPanelElements();
  const files = [...(extraFiles?.files || [])];
  const preview = MoodliaCorrectorFilePreview.render(filePreview, currentAssignmentData, files, currentCorrection?.skippedFiles || [], { addControl: addFiles, selection: evidenceSelection });
  const { plural } = MoodliaCorrectorI18n;
  evidenceSummary.textContent = currentAssignmentData || files.length
    ? [plural(preview.included, '$1 incluido', '$1 incluidos'), ...(preview.skipped ? [` · ${plural(preview.skipped, '$1 omitido', '$1 omitidos')}`] : [])].join('')
    : '';
  evidenceSummary.dataset.attention = String(preview.attention);
  // Skipped files or no evidence at all: show the evidence card unless a result is on screen.
  if (preview.attention && !currentCorrection?.parsed && !panel.dataset.correcting) panel.querySelector('[data-card="evidence"]').open = true;
  extraFilesSummary.dataset.empty = String(files.length === 0);

  if (files.length === 0) {
    extraFilesSummary.textContent = MoodliaCorrectorI18n.t('Sin archivos adicionales.');
    return;
  }

  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  const { MAX_ATTACHMENT_BYTES, MAX_TOTAL_ATTACHMENT_BYTES } = MoodliaCorrectorAttachmentSupport;
  const oversized = files.some(file => file.size > MAX_ATTACHMENT_BYTES) || totalBytes > MAX_TOTAL_ATTACHMENT_BYTES;
  extraFilesSummary.textContent = [
    `${MoodliaCorrectorI18n.plural(files.length, '$1 archivo adicional', '$1 archivos adicionales')}, ${(totalBytes / 1024 / 1024).toFixed(2)} MB.`,
    ...(oversized ? [MoodliaCorrectorI18n.t('Superan el límite de 20 MB por archivo o 40 MB en total: quita alguno antes de corregir.')] : []),
  ].join(' ');
};

// Only checked files are read. Ids keep the file's position in the list, which the preview
// uses to match files the service worker reports as skipped.
const readExtraFilesFromPanel = async (excluded = []) => {
  const { extraFiles } = getPanelElements();
  const attachments = [];
  const chosen = [];
  const { MAX_ATTACHMENT_BYTES, MAX_TOTAL_ATTACHMENT_BYTES } = MoodliaCorrectorAttachmentSupport;
  const limitError = 'Los archivos adicionales superan el límite de 20 MB por archivo o 40 MB en total.';
  // ZIP archives count towards the same 40 MB total as the other added files.
  let archiveBytes = 0;
  for (const [index, file] of [...(extraFiles?.files || [])].entries()) {
    const key = evidenceSelection.key('teacher-additional', file, index);
    if (MoodliaCorrectorFilePreview.isArchive(file)) {
      const listing = archiveListings.get(key);
      if (listing?.state !== 'ready') { chosen.push({ file, index }); continue; }
      const supported = listing.entries.filter(entry => entry.supported);
      const paths = supported.filter(entry => evidenceSelection.checked(`${key}::${entry.path}`, entry.selectedByDefault !== false)).map(entry => entry.path);
      for (const entry of supported) if (!paths.includes(entry.path)) excluded.push({ role: 'teacher-additional', name: `${file.name}/${entry.path}` });
      for (const entry of listing.entries) if (!entry.supported) excluded.push({ role: 'teacher-additional', name: `${file.name}/${entry.path}`, unreadable: true });
      if (!paths.length) continue;
      archiveBytes += file.size;
      if (file.size > MAX_ATTACHMENT_BYTES || archiveBytes > MAX_TOTAL_ATTACHMENT_BYTES) throw new Error(limitError);
      attachments.push({ index, attachment: { id: `extra-file-${index + 1}`, name: file.name, mimeType: file.type || 'application/zip', sizeBytes: file.size,
        source: 'manual-upload', archiveEntries: paths, base64Data: MoodliaCorrectorAttachmentSupport.bytesToBase64(await file.arrayBuffer()) } });
      continue;
    }
    if (MoodliaCorrectorAttachmentSupport.assess(file).supported !== false && !evidenceSelection.checked(key, true)) {
      excluded.push({ role: 'teacher-additional', name: file.name });
      continue;
    }
    chosen.push({ file, index });
  }
  const otherBytes = chosen.reduce((sum, entry) => sum + (MoodliaCorrectorAttachmentSupport.assess(entry.file).supported !== false ? entry.file.size : 0), 0);
  if (archiveBytes + otherBytes > MAX_TOTAL_ATTACHMENT_BYTES) throw new Error(limitError);
  const read = await MoodliaCorrectorAttachmentSupport.readSelectedFiles(chosen.map(entry => entry.file));
  read.forEach((attachment, position) => attachments.push({ index: chosen[position].index, attachment: { ...attachment, id: `extra-file-${chosen[position].index + 1}` } }));
  updateExtraFilesSummary();
  return attachments.sort((a, b) => a.index - b.index).map(entry => entry.attachment);
};

const buildPanelAssignmentData = async () => {
  await savedInstructionsReady;
  const teacherCriteria = await instructionsController.getValues();
  // A ZIP that could not be opened (a timeout, an expired session) is opened again: drawing the
  // file list starts a new listing for every archive without one.
  let failedListings = 0;
  for (const [key, listing] of archiveListings) if (listing.state === 'error') { archiveListings.delete(key); failedListings++; }
  if (failedListings) updateExtraFilesSummary();
  // A ZIP still being listed is waited for, so its selection applies.
  await Promise.all([...archiveListings.values()].map(listing => listing.promise).filter(Boolean));
  const teacherExcludedFiles = [];
  const extraFiles = await readExtraFilesFromPanel(teacherExcludedFiles);

  return {
    ...currentAssignmentData,
    assignmentFiles: applyEvidenceSelection(currentAssignmentData.assignmentFiles, 'assignment-reference', teacherExcludedFiles),
    submissionFiles: applyEvidenceSelection(currentAssignmentData.submissionFiles, 'student-submission', teacherExcludedFiles),
    teacherCriteria,
    extraInstructions: Object.values(teacherCriteria).filter(Boolean).join('\n\n'),
    extraFiles,
    teacherExcludedFiles,
  };
};

// A readable line per model call of the latest correction: total time, model load, prompt
// reading, generation and speed, when the provider reports them.
const DIAGNOSTIC_STAGE_LABELS = {
  'evidence-review': 'Revisión de evidencias', 'evidence-notes-condense': 'Resumen de notas',
  correction: 'Nota y comentario', 'schema-repair': 'Reparación de la respuesta', 'connection-test': 'Prueba de conexión',
};
const formatSeconds = (milliseconds) => `${(Number(milliseconds) / 1000).toLocaleString(MoodliaCorrectorI18n.locale.replace('_', '-'), { maximumFractionDigits: 1 })} s`;
const renderDiagnosticsSummary = (container, entries = []) => {
  if (!container) return;
  const requests = [];
  for (const entry of entries) {
    if (entry.stage === 'directAi.correction.start') break;
    if (entry.stage === 'directAi.request.done') requests.unshift(entry.detail || {});
  }
  container.hidden = requests.length === 0;
  if (!requests.length) { container.replaceChildren(); return; }
  const { t, message } = MoodliaCorrectorI18n;
  const title = document.createElement('p');
  title.textContent = t('Última corrección');
  const list = document.createElement('ol');
  for (const request of requests) {
    const details = [
      Number.isFinite(request.modelLoadMs) ? message`carga del modelo ${formatSeconds(request.modelLoadMs)}` : '',
      Number.isFinite(request.promptEvaluationMs) ? message`lectura ${formatSeconds(request.promptEvaluationMs)}` : '',
      Number.isFinite(request.generationMs) ? message`generación ${formatSeconds(request.generationMs)}` : '',
      Number.isFinite(request.tokensPerSecond) ? message`${request.tokensPerSecond} tokens/s` : '',
    ].filter(Boolean);
    const item = document.createElement('li');
    item.textContent = `${t(DIAGNOSTIC_STAGE_LABELS[request.stage] || request.stage || 'Nota y comentario')}: ${formatSeconds(request.elapsedMs)}${details.length ? ` (${details.join(', ')})` : ''}`;
    list.appendChild(item);
  }
  container.replaceChildren(title, list);
};

const refreshDiagnostics = async () => {
  try {
    const response = await sendBackgroundMessage({ type: 'mca.getDiagnostics' });
    if (!response?.ok) {
      return;
    }

    const { diagnostics, panel } = getPanelElements();
    renderDiagnosticsSummary(panel.querySelector('[data-diagnostics-summary]'), response.diagnostics);
    diagnostics.replaceChildren(
      ...response.diagnostics.slice(0, 20).map((item) => {
        const entry = document.createElement('div');
        entry.className = 'diagnostic-entry';
        entry.textContent = `${new Date(item.time).toLocaleTimeString()} ${item.stage} ${JSON.stringify(item.detail)}`;
        return entry;
      }),
    );
  } catch {
    // Diagnostics should never block correction.
  }
};

const setPageShift = (enabled) => {
  if (!document.body) {
    return;
  }

  if (enabled) {
    ensurePageLayoutStyle();
    originalPageStyles = originalPageStyles || {
      htmlClass: document.documentElement.className,
      bodyWidth: document.body.style.width,
      bodyMaxWidth: document.body.style.maxWidth,
      bodyTransition: document.body.style.transition,
    };
    document.body.style.transition = 'width 180ms ease, max-width 180ms ease';
    document.documentElement.classList.add('mca-panel-open');
    return;
  }

  document.documentElement.classList.remove('mca-panel-open');
  if (originalPageStyles) {
    document.body.style.width = originalPageStyles.bodyWidth;
    document.body.style.maxWidth = originalPageStyles.bodyMaxWidth;
    document.body.style.transition = originalPageStyles.bodyTransition;
    originalPageStyles = null;
  }
};

const openPanel = () => {
  const { panel } = getPanelElements();
  // Catch up with any navigation that happened while the panel was closed.
  navigationWatcher?.check();
  panel.dataset.open = 'true';
  document.getElementById(FLOATING_BUTTON_ID)?.setAttribute('data-panel-open', 'true');
  navigationWatcher?.observe();
  setPageShift(true);
  addPanelDiagnostic('panel.open');
  const revision = gradingPageRevision;
  const loadPanelData = () => void refreshPanelData().catch((error) => {
    if (revision !== gradingPageRevision) return;
    setPanelStatus(error.message);
    showPanelAlert('No se han podido leer los datos de Moodle', error.message, loadPanelData);
  });
  loadPanelData();
  void refreshAiRuntimeStatus();
  void refreshDiagnostics();
};

const closePanel = () => {
  pendingAutoCorrectKey = null;
  runningAutoCorrectKey = null;
  clearTimeout(panelRefreshTimer);
  const { panel } = getPanelElements();
  const focusWasInPanel = panel.contains(panel.getRootNode().activeElement);
  panel.dataset.open = 'false';
  const launcher = document.getElementById(FLOATING_BUTTON_ID);
  launcher?.setAttribute('data-panel-open', 'false');
  navigationWatcher?.pause();
  setPageShift(false);
  // Keyboard focus returns to the launcher, which reappears when the panel closes.
  if (focusWasInPanel && launcher && !launcher.hidden) shadowOf(launcher)?.querySelector('button')?.focus();
};

const updateDetectedList = (assignmentData) => {
  const { detectedList, gradingMode } = getPanelElements();
  gradingMode.textContent = describeGradingMode(assignmentData);
  setPanelContext(assignmentData);
  const gradingControls = assignmentData.gradingControls || {};
  const entries = [
    [MoodliaCorrectorI18n.t('Tarea Moodle'), assignmentData.page.detectedAsMoodleAssignment ? MoodliaCorrectorI18n.t('Sí') : MoodliaCorrectorI18n.t('No')],
    [MoodliaCorrectorI18n.t('Título'), assignmentData.assignmentTitle || MoodliaCorrectorI18n.t('No detectado')],
    [
      MoodliaCorrectorI18n.t('Descripción'),
      assignmentData.assignmentDescriptionLink?.url
        ? assignmentData.linkedAssignmentDescription?.text
          ? MoodliaCorrectorI18n.t('Enlace y contenido recuperados')
          : MoodliaCorrectorI18n.t('Enlace detectado')
        : MoodliaCorrectorI18n.t('No detectada'),
    ],
    [MoodliaCorrectorI18n.t('Instrucciones'), assignmentData.assignmentPrompt ? MoodliaCorrectorI18n.message`${assignmentData.assignmentPrompt.length} caracteres` : MoodliaCorrectorI18n.t('No detectadas')],
    [MoodliaCorrectorI18n.t('Texto en línea'), assignmentData.submissionText ? MoodliaCorrectorI18n.message`${assignmentData.submissionText.length} caracteres` : MoodliaCorrectorI18n.t('No detectado')],
    [MoodliaCorrectorI18n.t('Archivos entregados'), MoodliaCorrectorI18n.plural(assignmentData.submissionFiles.length, '$1 archivo', '$1 archivos')],
    [MoodliaCorrectorI18n.t('Archivos del enunciado'), MoodliaCorrectorI18n.plural(assignmentData.assignmentFiles?.length || 0, '$1 archivo', '$1 archivos')],
    [MoodliaCorrectorI18n.t('Rúbrica'), MoodliaCorrectorI18n.plural(assignmentData.rubric.length, '$1 criterio', '$1 criterios')],
    [
      MoodliaCorrectorI18n.t('Controles de rúbrica'),
      assignmentData.rubric.length
        ? MoodliaCorrectorI18n.message`${gradingControls.rubricCriteriaWithLevelControls || 0}/${assignmentData.rubric.length} controles de nivel, ${gradingControls.rubricCriteriaWithCommentBoxes || 0}/${assignmentData.rubric.length} comentarios`
        : MoodliaCorrectorI18n.t('No detectados'),
    ],
    [
      MoodliaCorrectorI18n.t('Comentario final'),
      gradingControls.finalFeedback
        ? MoodliaCorrectorI18n.message`Detectado (${gradingControls.finalFeedbackType})`
        : MoodliaCorrectorI18n.t('No detectado'),
    ],
    [MoodliaCorrectorI18n.t('Guía'), MoodliaCorrectorI18n.plural(assignmentData.gradingGuide.length, '$1 criterio', '$1 criterios')],
    [MoodliaCorrectorI18n.t('Puntuación máxima'), assignmentData.maxScore ?? MoodliaCorrectorI18n.t('No detectada')],
  ];

  detectedList.replaceChildren(
    ...entries.map(([label, value]) => {
      const row = document.createElement('div');
      const term = document.createElement('dt');
      const description = document.createElement('dd');
      term.textContent = label;
      description.textContent = String(value);
      row.append(term, description);
      return row;
    }),
  );
};

const refreshPanelData = async () => {
  const revision = gradingPageRevision;
  setPanelStatus(MoodliaCorrectorI18n.t('Detectando datos de Moodle...'));
  addPanelDiagnostic('extract.start');
  let assignmentData;
  try {
    assignmentData = await extractAssignmentData();
  } catch (error) {
    if (revision !== gradingPageRevision) return;
    throw error;
  }
  if (revision !== gradingPageRevision) return;
  addPanelDiagnostic('extract.gradePanelReady', { ready: isGradingPanelReady() });
  currentAssignmentData = assignmentData;
  savedInstructionsReady = instructionsController.setContext(assignmentData.instructionContext);

  const { assignment, correction } = getPanelElements();
  updateDetectedList(currentAssignmentData);
  updateExtraFilesSummary();
  renderAssignmentSummary(assignment, currentAssignmentData);

  if (!currentCorrection) {
    correction.value = '';
  }

  setPanelStatus(MoodliaCorrectorI18n.t('Datos detectados listos.'));
  addPanelDiagnostic('extract.done', {
    files: currentAssignmentData.submissionFiles.length,
    rubricCriteria: currentAssignmentData.rubric.length,
    rubricLevelControls: currentAssignmentData.gradingControls.rubricCriteriaWithLevelControls,
    rubricCommentBoxes: currentAssignmentData.gradingControls.rubricCriteriaWithCommentBoxes,
    finalFeedback: currentAssignmentData.gradingControls.finalFeedback,
    guideCriteria: currentAssignmentData.gradingGuide.length,
    guideScoreInputs: currentAssignmentData.gradingControls.guideCriteriaWithScoreInputs,
    scaleOptions: currentAssignmentData.gradeScaleOptions?.length || 0,
    onlineText: Boolean(currentAssignmentData.submissionText),
  });
};

const getFirstTextValue = (...values) => {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  }
  return '';
};

const getModelId = (modelInfo) => {
  if (typeof modelInfo === 'string') {
    return modelInfo;
  }

  return getFirstTextValue(modelInfo?.id, modelInfo?.model, modelInfo?.name, modelInfo?.value);
};

const getModelLabel = (modelInfo) => {
  if (typeof modelInfo === 'string') {
    return modelInfo;
  }

  return getFirstTextValue(modelInfo?.label, modelInfo?.displayName, modelInfo?.name, modelInfo?.model, modelInfo?.id);
};

const formatCostAmount = (value, currency = 'USD') => {
  const amount = Number(value);
  if (!Number.isFinite(amount)) {
    return String(value || '').trim();
  }

  const symbol = currency === 'USD' ? '$' : `${currency} `;
  const precision = amount >= 1 ? 2 : amount >= 0.01 ? 4 : 6;
  return `${symbol}${amount.toFixed(precision).replace(/\.?0+$/, '')}`;
};

const getCostRate = (pricing, keys, unit) => {
  for (const key of keys) {
    const value = pricing?.[key];
    if (value === undefined || value === null || value === '') {
      continue;
    }

    const numericValue = Number(value);
    const shouldScaleTokenPrice = !unit && (key === 'prompt' || key === 'completion') && numericValue < 0.001;
    return {
      value: Number.isFinite(numericValue) && shouldScaleTokenPrice ? numericValue * 1_000_000 : value,
      unit: shouldScaleTokenPrice ? '1M tokens' : unit,
    };
  }

  return null;
};

const getAiCostText = (source) => {
  if (!source || typeof source !== 'object') {
    return '';
  }

  const directCost = getFirstTextValue(
    source.costLabel,
    source.priceLabel,
    source.pricingLabel,
    source.billingLabel,
    source.costDescription,
    source.priceDescription,
  );
  if (directCost) {
    return directCost;
  }

  if (source.free === true || source.isFree === true) {
    return MoodliaCorrectorI18n.t('free');
  }

  const pricing = source.pricing || source.price || source.cost || source.billing;
  if (typeof pricing === 'string') {
    return pricing.trim();
  }

  if (typeof pricing === 'number') {
    return formatCostAmount(pricing);
  }

  if (!pricing || typeof pricing !== 'object') {
    return '';
  }

  const nestedCost = getFirstTextValue(pricing.label, pricing.description, pricing.text);
  if (nestedCost) {
    return nestedCost;
  }

  const currency = pricing.currency || pricing.currencyCode || source.currency || 'USD';
  const unit = pricing.unit || pricing.per || pricing.rateUnit || '';
  const inputRate = getCostRate(
    pricing,
    ['inputUsdPerMillionTokens', 'inputUsdPer1MTokens', 'inputPerMillionTokens', 'input', 'prompt'],
    unit,
  );
  const outputRate = getCostRate(
    pricing,
    ['outputUsdPerMillionTokens', 'outputUsdPer1MTokens', 'outputPerMillionTokens', 'output', 'completion'],
    unit,
  );

  if (inputRate || outputRate) {
    const costUnit = inputRate?.unit || outputRate?.unit || unit || '1M tokens';
    return [
      inputRate ? MoodliaCorrectorI18n.message`input ${formatCostAmount(inputRate.value, currency)}` : '',
      outputRate ? MoodliaCorrectorI18n.message`output ${formatCostAmount(outputRate.value, currency)}` : '',
    ]
      .filter(Boolean)
      .join(' / ')
      .concat(' ', MoodliaCorrectorI18n.message`per ${costUnit}`);
  }

  const flatAmount = pricing.amount ?? pricing.value ?? pricing.rate;
  if (flatAmount !== undefined && flatAmount !== null && flatAmount !== '') {
    return `${formatCostAmount(flatAmount, currency)}${unit ? ` ${MoodliaCorrectorI18n.message`per ${unit}`}` : ''}`;
  }

  return '';
};

const createOptionLabelWithCost = (label, costText) => (costText ? `${label} - ${costText}` : label);

const renderAiRuntimeControls = () => {
  const { provider, model, runtimeState, runtimeCost } = getPanelElements();
  provider.replaceChildren();
  model.replaceChildren();
  runtimeCost.hidden = true;
  runtimeCost.textContent = '';

  if (!aiRuntimeStatus?.providers?.length) {
    provider.append(new Option(MoodliaCorrectorI18n.t('IA no disponible'), ''));
    model.append(new Option(MoodliaCorrectorI18n.t('Sin modelos'), ''));
    provider.disabled = true;
    model.disabled = true;
    runtimeState.textContent = MoodliaCorrectorI18n.t('No se ha detectado la IA o no ha devuelto capacidades.');
    updateAiChip();
    return;
  }

  const availableProviders = aiRuntimeStatus.providers.filter((item) => item.reachable || item.available);
  provider.disabled = false;
  for (const [id, definition] of Object.entries(MoodliaCorrectorAiProviders)) provider.append(new Option(MoodliaCorrectorI18n.t(definition.label), id));

  provider.value = aiRuntimeStatus.appConfig?.provider || '';
  const selectedProvider = availableProviders.find((item) => item.provider === provider.value);
  const models = selectedProvider?.models || [];

  model.disabled = !provider.value || models.length === 0;
  model.append(new Option(provider.value ? MoodliaCorrectorI18n.t('Modelo predeterminado') : MoodliaCorrectorI18n.t('Selecciona proveedor'), ''));

  const query = getPanelElements().panel.querySelector('[data-model-search]').value.trim().toLocaleLowerCase();
  const configuredModelId = aiRuntimeStatus.appConfig?.model || '';
  for (const modelInfo of models.filter(item => getModelId(item) === configuredModelId || `${getModelLabel(item)} ${getModelId(item)}`.toLocaleLowerCase().includes(query))) {
    const modelId = getModelId(modelInfo);
    if (!modelId) {
      continue;
    }

    model.append(new Option(createOptionLabelWithCost(getModelLabel(modelInfo) || modelId, getAiCostText(modelInfo)), modelId));
  }

  const configuredModel = aiRuntimeStatus.appConfig?.model || '';
  model.value = models.some((modelInfo) => getModelId(modelInfo) === configuredModel) ? configuredModel : '';
  const selectedModel = models.find((modelInfo) => getModelId(modelInfo) === model.value);
  const selectedCost = getAiCostText(selectedModel) || getAiCostText(selectedProvider);
  if (selectedCost) {
    runtimeCost.textContent = MoodliaCorrectorI18n.message`Coste: ${selectedCost}`;
    runtimeCost.hidden = false;
  }
  runtimeState.textContent =
    availableProviders.length > 0
      ? MoodliaCorrectorI18n.message`Listo. ${MoodliaCorrectorI18n.plural(availableProviders.length, '$1 proveedor disponible', '$1 proveedores disponibles')}.`
      : aiRuntimeStatus.appConfig?.reason || MoodliaCorrectorI18n.t('No se ha podido conectar con la IA. Abre Opciones.');
  if (aiRuntimeStatus.appConfig?.reason) runtimeState.textContent = aiRuntimeStatus.appConfig.reason;
  else if (!aiRuntimeStatus.appConfig?.configured) runtimeState.textContent = MoodliaCorrectorI18n.t('Servidor conectado. Selecciona un modelo para corregir.');
  // Whether the chosen model reads images; shown only when the server reports it.
  const capability = getPanelElements().panel.querySelector('[data-model-capability]');
  const vision = aiRuntimeStatus.appConfig?.modelVision;
  capability.hidden = typeof vision !== 'boolean' || model.value !== aiRuntimeStatus.appConfig?.model;
  capability.dataset.vision = String(vision);
  capability.querySelector('[data-capability-chip]').textContent = MoodliaCorrectorI18n.t(vision ? 'Lee imágenes' : 'Solo texto');
  capability.querySelector('[data-capability-text]').textContent = MoodliaCorrectorI18n.t(vision ? 'Puede corregir PDF e imágenes.' : 'No puede corregir PDF ni imágenes: elige un modelo con visión.');
  updateAiChip();
};

const refreshAiRuntimeStatus = async () => {
  const revision = ++aiStatusRevision;
  try {
    addPanelDiagnostic('ai.status.start');
    const response = await sendBackgroundMessage({ type: 'mca.getAiRuntimeStatus' });
    if (!response?.ok) {
      throw new Error(response?.error || MoodliaCorrectorI18n.t('No se ha podido leer el estado de la IA.'));
    }

    if (revision !== aiStatusRevision) return;
    aiRuntimeStatus = response.status;
    renderAiRuntimeControls();
    addPanelDiagnostic('ai.status.ok', {
      providers: response.status.providers?.length || 0,
      extension: response.status.extension?.id || null,
    });
    void refreshDiagnostics();
  } catch (error) {
    if (revision !== aiStatusRevision) return;
    aiRuntimeStatus = null;
    renderAiRuntimeControls();
    const message = error.message || String(error);
    getPanelElements().runtimeState.textContent = message;
    setPanelStatus(message);
    addPanelDiagnostic('ai.status.error', { message });
    void refreshDiagnostics();
  }
};

let aiSelectionRevision = 0;
const saveAiRuntimeSelection = async (providerChanged) => {
  const revision = ++aiSelectionRevision;
  ++aiStatusRevision;
  const { provider, model } = getPanelElements();
  const config = {
    ...(provider.value ? { provider: provider.value } : {}),
    ...(model.value && !providerChanged ? { model: model.value } : {}),
  };

  if (providerChanged) {
    const stored = await chrome.storage.local.get('mca.aiProviderConfigs');
    if (revision !== aiSelectionRevision) return;
    const profile = stored['mca.aiProviderConfigs']?.[config.provider];
    config.baseUrl = profile?.baseUrl || MoodliaCorrectorAiProviders[config.provider].baseUrl;
    config.model = profile?.model || '';
  }

  const response = await sendBackgroundMessage({
    type: 'mca.setAiRuntimeConfig',
    config,
  });
  if (revision !== aiSelectionRevision) return;

  if (!response?.ok) {
    setPanelStatus(response?.error || MoodliaCorrectorI18n.t('No se ha podido guardar la configuración de IA.'));
    return;
  }

  aiRuntimeStatus = {
    ...aiRuntimeStatus,
    appConfig: response.config,
  };
  renderAiRuntimeControls();
  await refreshAiRuntimeStatus();
  if (revision === aiSelectionRevision) setPanelStatus(MoodliaCorrectorI18n.t('Configuración de IA guardada.'));
};

let settingsFrame = null;
let settingsFrameRequest = null;
let panelConnectionTestId = null;
const setAiSettingsMode = async (mode) => {
  const panel = getPanelElements().panel;
  for (const button of panel.querySelectorAll('[data-ai-mode]')) {
    const selected = button.dataset.aiMode === mode;
    button.setAttribute('aria-pressed', String(selected));
    button.classList.toggle('secondary', !selected);
  }
  panel.querySelector('[data-ai-simple]').hidden = mode !== 'simple';
  const advanced = panel.querySelector('[data-ai-advanced]');
  advanced.hidden = mode !== 'advanced';
  if (mode !== 'advanced') {
    if (settingsFrame) settingsFrame.contentWindow.postMessage({ type: 'mca.cancelSettingsTest', token: new URL(settingsFrame.src).searchParams.get('token') }, new URL(settingsFrame.src).protocol + '//' + new URL(settingsFrame.src).host);
    return;
  }
  if (!settingsFrame) {
    if (!settingsFrameRequest) settingsFrameRequest = sendBackgroundMessage({ type: 'mca.createSettingsFrame' }).finally(() => { settingsFrameRequest = null; });
    const response = await settingsFrameRequest;
    if (advanced.hidden || settingsFrame) return;
    if (!response?.ok) throw new Error(response?.error || MoodliaCorrectorI18n.t('No se puede abrir la configuración avanzada.'));
    const frame = document.createElement('iframe');
    frame.title = MoodliaCorrectorI18n.t('Configuración avanzada de IA');
    frame.src = response.url;
    frame.style.cssText = 'width:100%;height:900px;border:0;display:block;background:white;';
    frame.referrerPolicy = 'no-referrer';
    settingsFrame = frame;
    advanced.replaceChildren(frame);
  }
};
window.addEventListener('message', event => {
  if (!settingsFrame || event.source !== settingsFrame.contentWindow || event.origin !== chrome.runtime.getURL('').replace(/\/$/, '') || event.data?.type !== 'mca.settingsFrameSize' || event.data.token !== new URL(settingsFrame.src).searchParams.get('token')) return;
  if (Number.isFinite(event.data.height)) settingsFrame.style.height = `${Math.min(3000, Math.max(200, event.data.height))}px`;
});
const testPanelAiConnection = async () => {
  const button = getPanelElements().panel.querySelector('[data-runtime-options]');
  if (panelConnectionTestId) {
    await sendBackgroundMessage({ type: 'mca.cancelCorrection', requestId: panelConnectionTestId });
    return;
  }
  const revision = gradingPageRevision;
  const requestId = crypto.randomUUID();
  panelConnectionTestId = requestId;
  button.textContent = MoodliaCorrectorI18n.t('Cancelar prueba');
  try {
    setPanelStatus(MoodliaCorrectorI18n.t('Probando la conexión con datos ficticios...'));
    const response = await sendBackgroundMessage({ type: 'mca.testAiConnection', requestId });
    if (revision !== gradingPageRevision || panelConnectionTestId !== requestId) return;
    if (!response?.ok) throw new Error(response?.error || MoodliaCorrectorI18n.t('No se ha podido verificar la conexión.'));
    setPanelStatus(MoodliaCorrectorI18n.message`Conexión verificada: ${MoodliaCorrectorAiProviders[response.result.provider]?.label || response.result.provider} / ${response.result.model}.`);
  } catch (error) { if (revision === gradingPageRevision && panelConnectionTestId === requestId) setPanelStatus(error.message || String(error)); }
  finally { if (panelConnectionTestId === requestId) { panelConnectionTestId = null; button.textContent = MoodliaCorrectorI18n.t('Probar conexión'); } }
};
chrome.storage.onChanged?.addListener((changes, area) => {
  if (area === 'local' && changes['mca.aiConfig'] && document.getElementById(PANEL_ID)) {
    if (settingsFrame && getPanelElements().panel.querySelector('[data-ai-advanced]').hidden) { settingsFrame.remove(); settingsFrame = null; }
    void refreshAiRuntimeStatus();
  }
});

const requestCorrectionFromPanel = async () => {
  const revision = gradingPageRevision;
  // The student this correction is for, also when the page has moved on by the time it ends.
  const studentKey = currentStudentKey();
  const { correction, correctButton, cancelButton } = getPanelElements();
  // The button stays disabled from the click until the correction ends, including while a ZIP is
  // still being opened, so repeated clicks never send more than one request.
  if (correctButton.disabled) return;
  correctButton.disabled = true;
  hidePanelAlert();
  correctionCancelRequested = false;
  const retry = () => void requestCorrectionFromPanel().catch(error => setPanelStatus(error.message || String(error)));
  // Re-enabled only when no correction is running for the page now shown.
  const releaseButton = () => { if (cancelButton.hidden) correctButton.disabled = false; };
  let assignmentForCorrection;
  try {
    if (!currentAssignmentData) await refreshPanelData();
    if (revision !== gradingPageRevision) { releaseButton(); return; }
    if ([...archiveListings.values()].some(listing => listing.promise)) setPanelStatus(MoodliaCorrectorI18n.t('Abriendo el ZIP...'));
    assignmentForCorrection = await buildPanelAssignmentData();
  } catch (error) {
    if (revision === gradingPageRevision) {
      setPanelStatus(error.message || String(error));
      showPanelAlert('No se ha podido preparar la corrección', error.message || String(error), retry);
    }
    releaseButton();
    return;
  }
  if (revision !== gradingPageRevision) { releaseButton(); return; }
  setPanelStatus(MoodliaCorrectorI18n.t('Solicitando corrección a la IA...'));
  addPanelDiagnostic('correction.click', {
    files: assignmentForCorrection.submissionFiles.length,
    extraFiles: assignmentForCorrection.extraFiles.length,
    hasExtraInstructions: Boolean(assignmentForCorrection.extraInstructions),
    rubricCriteria: assignmentForCorrection.rubric.length,
  });
  correctButton.disabled = true;
  cancelButton.hidden = false;
  cancelButton.style.display = '';
  showCorrectionProgress(true);

  try {
    addPanelDiagnostic('correction.pageAi.start');
    const result = await requestAiCorrectionFromPage(assignmentForCorrection, {
      onProgress: (progress) => {
        if (revision !== gradingPageRevision) return;
        const status = progressStatus(progress);
        updateCorrectionProgress(progress, status);
        if (!status) return;
        // The plan stays visible in the result area while the later stages update the status.
        if (progress.stage === 'plan') showCorrectionPlan(status);
        progressStatusText = status;
        refreshProgressStatus();
      },
    });
    correctedStudents.add(studentKey);
    if (revision !== gradingPageRevision) return;
    currentCorrection = { ...result, runSummary: summarizeProgressRun() };
    updateExtraFilesSummary();
    renderCorrectionResult(currentCorrection);
    correction.value = JSON.stringify(currentCorrection.parsed || currentCorrection.text, null, 2);
    updateCorrectionProgress({ stage: 'apply' }, '');
    const applyResult = await applyCorrectionWhenReady(currentCorrection);
    if (revision !== gradingPageRevision) return;
    setPanelStatus(appliedStatus(applyResult));
    addPanelDiagnostic('correction.ok', {
      provider: currentCorrection.provider,
      model: currentCorrection.model,
      parsed: Boolean(currentCorrection.parsed),
      applied: applyResult,
    });
  } catch (error) {
    if (revision !== gradingPageRevision) return;
    const message = error.message || String(error);
    setPanelStatus(message);
    addPanelDiagnostic('correction.error', { message });
    if (!correctionCancelRequested) showPanelAlert('No se ha podido completar la corrección', message, retry);
  } finally {
    if (revision === gradingPageRevision) {
      correctButton.disabled = false;
      cancelButton.hidden = true;
      cancelButton.style.display = 'none';
      showCorrectionProgress(false);
      if (!currentCorrection?.parsed) setCardLayout('start');
      void refreshDiagnostics();
    }
  }
};

const applyCorrectionFromPanel = async () => {
  const revision = gradingPageRevision;
  if (!currentAssignmentData) {
    await refreshPanelData();
  }
  if (revision !== gradingPageRevision) return;

  const { externalCorrection, correction, applyCorrectionButton } = getPanelElements();
  const editedValue = externalCorrection.value.trim() || correction.value.trim();

  if (!editedValue) {
    setPanelStatus(MoodliaCorrectorI18n.t('Pega un JSON de corrección antes de aplicarlo.'));
    return;
  }

  let parsed;

  try {
    parsed = JSON.parse(editedValue);
  } catch (error) {
    const message = error.message || String(error);
    setPanelStatus(MoodliaCorrectorI18n.message`JSON inválido: ${message}`);
    showPanelAlert('No se ha podido aplicar el JSON', MoodliaCorrectorI18n.message`JSON inválido: ${message}`);
    addPanelDiagnostic('manualCorrection.invalidJson', { message });
    return;
  }

  const correctionToApply = {
    ...currentCorrection,
    parsed,
  };

  applyCorrectionButton.disabled = true;
  try {
    const result = await applyCorrectionWhenReady(correctionToApply);
    if (revision !== gradingPageRevision) return;
    currentCorrection = correctionToApply;
    renderCorrectionResult(currentCorrection);
    setPanelStatus(appliedStatus(result));
    addPanelDiagnostic('manualCorrection.applied', result);
  } catch (error) {
    if (revision === gradingPageRevision) throw error;
  } finally {
    if (revision === gradingPageRevision) applyCorrectionButton.disabled = false;
  }
};

const getNavigationIdentity = () => JSON.stringify({
  url: location.href,
  user: document.querySelector('input[name="userid"]')?.value || '',
  attempt: document.querySelector('input[name="attemptnumber"]')?.value || '',
  student: document.querySelector('[data-region="user-info"], .useridentity, .fullname, .submissionuser')?.textContent || '',
  instructionContext: getInstructionContext(),
  submission: document.querySelector('.assignsubmission_onlinetext, [data-region="submission-text"]')?.textContent || '',
  onlineImages: [...document.querySelectorAll(`${onlineSubmissionSelectors.map(selector => `${selector} img[src]`).join(', ')}`)].map(image => image.getAttribute('src')),
  files: [...document.querySelectorAll('.assignsubmission_file a[href], .fileuploadsubmission a[href], a[href*="/assignsubmission_file/"]')].map(link => link.href),
});

// With "correct when moving to the next student" on, a correction starts once the
// next student's data is read. It does not start for a student who already has a
// grade in Moodle's form, nor again for a student corrected on this page (saving
// reloads the same student), and nothing is saved: the teacher still reviews and
// saves each grade.
const AUTO_CORRECT_STORAGE_KEY = 'mca.autoCorrectNext';
// The teacher's choice, changed only by a real input; the check box can be changed by page scripts.
let autoCorrectEnabled = false;
const correctedStudents = new Set();
// Moodle's grader loads the next student in steps (user, then submission and files), and
// each step resets the panel. The pending start survives those resets for the same student.
let pendingAutoCorrectKey = null;
// The student whose automatic correction is running. Moodle can still update that student's
// page after it starts; the reset cancels the request, so it is started again, at most twice.
let runningAutoCorrectKey = null;
const autoCorrectRestarts = new Map();
const MAX_AUTO_CORRECT_RESTARTS = 2;

// A grade already in Moodle's form: a direct grade, a scale value, a rubric level or a guide score.
const hasExistingGrade = () => {
  const gradeArea = document.querySelector('[data-region="grade"]') || document;
  if (findGradeInput()?.value.trim()) return true;
  if (Number(findGradeScaleSelect()?.value) > 0) return true;
  if (gradeArea.querySelector('input[type="radio"][name^="advancedgrading["][name$="[levelid]"]:checked')) return true;
  return [...gradeArea.querySelectorAll('input[name^="advancedgrading["][name$="[score]"]')].some(input => input.value.trim() !== '');
};
const currentStudentKey = () => JSON.stringify([location.pathname, new URLSearchParams(location.search).get('id'),
  getGradedUserId(), getGradedAttemptNumber()]);
let lastStudentKey = null;

const resetAssistantForNavigation = (refresh = true) => {
  gradingPageRevision++;
  const previousStudentKey = lastStudentKey;
  lastStudentKey = currentStudentKey();
  const interruptedAutoKey = runningAutoCorrectKey;
  runningAutoCorrectKey = null;
  if (panelConnectionTestId) { void sendBackgroundMessage({ type: 'mca.cancelCorrection', requestId: panelConnectionTestId }).catch(() => {}); panelConnectionTestId = null; getPanelElements().panel.querySelector('[data-runtime-options]').textContent = MoodliaCorrectorI18n.t('Probar conexión'); }
  if (settingsFrame) { settingsFrame.contentWindow.postMessage({ type: 'mca.cancelSettingsTest', token: new URL(settingsFrame.src).searchParams.get('token') }, new URL(settingsFrame.src).origin); settingsFrame.remove(); settingsFrame = null; }
  void setAiSettingsMode('simple');
  savedInstructionsReady = instructionsController.setContext(isSupportedGraderUrl() ? getInstructionContext() : {});
  void savedInstructionsReady.then(updateCriteriaTabs, () => {});
  setPanelContext(null);
  showCorrectionProgress(false);
  hidePanelAlert();
  const requestId = activeCorrectionRequestId;
  activeCorrectionRequestId = null;
  if (requestId) void sendBackgroundMessage({ type: 'mca.cancelCorrection', requestId }).catch(() => {});
  currentAssignmentData = null;
  currentCorrection = null;
  renderCorrectionResult(null);
  showPanelTool(getPanelElements().panel);
  clearTimeout(panelRefreshTimer);
  const elements = getPanelElements();
  for (const field of [elements.correction, elements.externalCorrection, elements.extraFiles]) field.value = '';
  elements.assignment.replaceChildren();
  elements.detectedList.replaceChildren();
  elements.diagnostics.replaceChildren();
  elements.gradingMode.textContent = MoodliaCorrectorI18n.t('Modo: pendiente de detectar');
  elements.correctButton.disabled = false;
  elements.applyCorrectionButton.disabled = false;
  elements.cancelButton.hidden = true;
  elements.cancelButton.style.display = 'none';
  if (previousStudentKey !== lastStudentKey) {
    fileSelection.clear();
    archiveListings.clear();
  }
  // A new student starts with closed file groups and the criteria open.
  elements.panel.querySelector('[data-evidence-summary]').dataset.attention = 'false';
  elements.filePreview.replaceChildren(elements.addFiles);
  setCardLayout('start');
  updateExtraFilesSummary();
  setPanelStatus(MoodliaCorrectorI18n.t('Página cambiada. Corrector reiniciado.'));
  if (!isSupportedGraderUrl()) {
    pendingAutoCorrectKey = null;
    runningAutoCorrectKey = null;
    closePanel();
    document.getElementById(FLOATING_BUTTON_ID).hidden = true;
    return;
  }
  document.getElementById(FLOATING_BUTTON_ID).hidden = false;
  if (refresh && elements.panel.dataset.open === 'true') {
    const revision = gradingPageRevision;
    const studentKey = lastStudentKey;
    if (previousStudentKey !== null && studentKey !== previousStudentKey) {
      pendingAutoCorrectKey = autoCorrectEnabled && !correctedStudents.has(studentKey) ? studentKey : null;
    } else if (autoCorrectEnabled && interruptedAutoKey === studentKey && !correctedStudents.has(studentKey)) {
      const restarts = autoCorrectRestarts.get(studentKey) || 0;
      if (restarts < MAX_AUTO_CORRECT_RESTARTS) {
        autoCorrectRestarts.set(studentKey, restarts + 1);
        pendingAutoCorrectKey = studentKey;
      }
    }
    panelRefreshTimer = setTimeout(() => {
      void refreshPanelData().then(() => {
        if (!autoCorrectEnabled || elements.panel.dataset.open !== 'true' || revision !== gradingPageRevision || pendingAutoCorrectKey !== studentKey || currentStudentKey() !== studentKey) return undefined;
        pendingAutoCorrectKey = null;
        if (hasExistingGrade()) {
          setPanelStatus(MoodliaCorrectorI18n.t('Este alumno ya tiene nota: no se corrige automáticamente.'));
          return undefined;
        }
        runningAutoCorrectKey = studentKey;
        return requestCorrectionFromPanel().finally(() => {
          if (revision === gradingPageRevision && runningAutoCorrectKey === studentKey) runningAutoCorrectKey = null;
        });
      }).catch((error) => {
        if (revision === gradingPageRevision) setPanelStatus(error.message);
      });
    }, 300);
  }
};

// Page observation runs only while the panel is open: a closed panel needs no live
// updates, and opening it first compares the page identity and resets if the
// student, attempt or page changed meanwhile. History and navigation events are
// cheap and stay attached, so leaving the grader still hides the button.
let navigationWatcher = null;
const watchGradingNavigation = () => {
  lastStudentKey = currentStudentKey();
  let identity = getNavigationIdentity();
  let watching = false;
  let checkTimer = null;
  let propertyTimer = null;
  const host = document.getElementById(PANEL_ID);
  const scalarIdentity = () => JSON.stringify([location.href,
    document.querySelector('input[name="userid"]')?.value || '',
    document.querySelector('input[name="attemptnumber"]')?.value || '',
    document.body.className.match(/\bcourse-(\d+)\b/)?.[1] || '']);
  let scalar = scalarIdentity();
  const pause = (state = isSupportedGraderUrl() ? 'paused' : 'stopped') => {
    watching = false;
    clearTimeout(checkTimer);
    checkTimer = null;
    clearInterval(propertyTimer);
    propertyTimer = null;
    observer.disconnect();
    host.dataset.navigationWatch = state;
  };
  const check = () => {
    checkTimer = null;
    if (!isSupportedGraderUrl()) {
      pause('stopped');
      identity = '';
      resetAssistantForNavigation(false);
      return;
    }
    const next = getNavigationIdentity();
    scalar = scalarIdentity();
    if (next !== identity) { identity = next; resetAssistantForNavigation(); }
  };
  const schedule = () => {
    if (watching && checkTimer === null) checkTimer = setTimeout(check, 100);
  };
  // Timers, chat widgets and theme animations elsewhere on the page do not change a submission.
  // Ignore their mutations before serializing the submission and scanning Moodle links.
  const navigationRegion = `${studentAuthoredSelector}, [data-region="grade"], [data-region="user-info"], .useridentity, .fullname, .submissionuser, .assignsubmission_file, .fileuploadsubmission, input, ${assignmentDescriptionSelectors.join(', ')}`;
  const affectsNavigation = (node) => {
    const element = node.nodeType === 1 ? node : node.parentElement;
    return Boolean(element && (element.matches(navigationRegion) || element.closest(navigationRegion) || element.querySelector(navigationRegion)));
  };
  const observer = new MutationObserver(records => {
    if (records.some(record => affectsNavigation(record.target) || [...record.addedNodes, ...record.removedNodes].some(affectsNavigation))) schedule();
  });
  const observe = () => {
    if (!isSupportedGraderUrl()) return pause('stopped');
    if (getPanelElements().panel.dataset.open !== 'true') return pause('paused');
    if (watching) return undefined;
    watching = true;
    host.dataset.navigationWatch = 'active';
    observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['value', 'src', 'href'] });
    // Only property changes lacking DOM/navigation events need a lightweight fallback.
    propertyTimer = setInterval(() => {
      const next = scalarIdentity();
      if (next !== scalar) { scalar = next; check(); }
    }, 1000);
    return undefined;
  };
  const navigate = () => { check(); observe(); };
  window.addEventListener('popstate', navigate);
  window.addEventListener('hashchange', navigate);
  window.navigation?.addEventListener('currententrychange', navigate);
  window.addEventListener('pagehide', () => { pause('stopped'); identity = ''; resetAssistantForNavigation(false); });
  window.addEventListener('pageshow', event => { if (event.persisted) navigate(); });
  navigationWatcher = { check, observe, pause };
  observe();
};

const initializeAssistantUi = () => {
  createFloatingButton();
  createSidePanel();
  updateExtraFilesSummary();
  const elements = getPanelElements();
  instructionsController = MoodliaCorrectorPreferences.createController({
    course: elements.courseInstructions, assignment: elements.assignmentInstructions, case: elements.extraInstructions,
  }, setPanelStatus, elements.recoverInstructions);
  savedInstructionsReady = instructionsController.setContext(getInstructionContext());
  void savedInstructionsReady.then(updateCriteriaTabs, () => {});
  watchGradingNavigation();
};

if (isSupportedGraderUrl()) {
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'mca.openPanel') {
      openPanel();
      sendResponse({ ok: true });
      return false;
    }
    if (message?.type === 'mca.cancelCorrectionFromPage') {
      void cancelCorrectionFromPage()
        .then(() => sendResponse({ ok: true }))
        .catch((error) => sendResponse({ ok: false, error: error.message }));
      return true;
    }
    if (message?.type === 'mca.extractAssignment') {
      void extractAssignmentData()
        .then((assignmentData) => {
          currentAssignmentData = assignmentData;
          savedInstructionsReady = instructionsController.setContext(assignmentData.instructionContext);
          updateExtraFilesSummary();
          sendResponse({ ok: true, assignmentData });
        })
        .catch((error) => sendResponse({ ok: false, error: error.message || String(error) }));
      return true;
    }

    if (message?.type === 'mca.applyCorrection') {
      void applyCorrectionWhenReady(message.correction)
        .then((result) => sendResponse({ ok: true, result }))
        .catch((error) => sendResponse({ ok: false, error: error.message || String(error) }));
      return true;
    }

    if (message?.type === 'mca.requestCorrection') {
      void waitForGradingPanelReady()
        .then(() =>
          message.assignmentData || extractAssignmentData(),
        )
        .then((assignmentData) => {
          if (!message.assignmentData) currentAssignmentData = assignmentData;
          return requestAiCorrectionFromPage(assignmentData);
        })
        .then((correction) => sendResponse({ ok: true, correction }))
        .catch((error) => sendResponse({ ok: false, error: error.message || String(error) }));
      return true;
    }

    return false;
  });

  initializeAssistantUi();
}

})();

/**
 * Tri-Mail — Material Design 3 List-Detail PWA Controller
 * Owner: David McAughtry
 */

import { ALLOWED_GMAIL_SCOPES } from './safety.js?v=3.4';
import { triageThreads } from './triage-engine.js?v=3.4';
import { produceBritishDraft, buildSalutation, ensureGreetingAndSignature } from './british-drafter.js?v=3.4';
import { buildDemoRawThreads } from './demo-data.js?v=3.4';
import { SafeGmailClient } from './gmail-client.js?v=3.4';
import {
  loadWorkspaceState,
  saveWorkspaceState,
  mergeTriagedThreads,
  buildDraftsExportText,
} from './storage.js?v=3.4';
import { BritishDictationController, isSpeechRecognitionSupported } from './speech.js?v=3.4';

const gmailClient = new SafeGmailClient();
const dictation = new BritishDictationController();

let state = null;
let currentTab = 'active'; // 'active' | 'pending' | 'excluded' | 'done'
let doneFilter = 'all'; // 'all' | 'no_action' | 'archived'
let selectedThreadId = null;
let isSyncing = false;
let excludedFilterQuery = '';
let showBulkExcluded = false;
let saveTimer = null;

// DOM refs
const el = {
  listView: document.getElementById('listView'),
  detailView: document.getElementById('detailView'),
  syncStatusText: document.getElementById('syncStatusText'),
  syncErrorBox: document.getElementById('syncErrorBox'),
  modeBanner: document.getElementById('modeBanner'),
  refreshBtn: document.getElementById('refreshBtn'),
  exportBtn: document.getElementById('exportBtn'),
  settingsBtn: document.getElementById('settingsBtn'),
  updateAppBtn: document.getElementById('updateAppBtn'),
  headerActiveCount: document.getElementById('headerActiveCount'),
  tabButtons: Array.from(document.querySelectorAll('[data-tab]')),
  doneSubBar: document.getElementById('doneSubBar'),
  doneFilterButtons: Array.from(document.querySelectorAll('[data-done-filter]')),
  countActive: document.getElementById('count-active'),
  countPending: document.getElementById('count-pending'),
  countExcluded: document.getElementById('count-excluded'),
  countDoneAll: document.getElementById('count-done-all'),
  countNoAction: document.getElementById('count-no-action'),
  countArchived: document.getElementById('count-archived'),
  threadList: document.getElementById('threadList'),
  excludedView: document.getElementById('excludedView'),
  excludedSearchInput: document.getElementById('excludedSearchInput'),
  showBulkExcludedCheckbox: document.getElementById('showBulkExcludedCheckbox'),
  excludedList: document.getElementById('excludedList'),
  settingsModal: document.getElementById('settingsModal'),
  closeSettingsBtn: document.getElementById('closeSettingsBtn'),
  checkUpdateBtn: document.getElementById('checkUpdateBtn'),
  settingsForm: document.getElementById('settingsForm'),
  clientIdInput: document.getElementById('clientIdInput'),
  geminiKeyInput: document.getElementById('geminiKeyInput'),
  morningTimeInput: document.getElementById('morningTimeInput'),
  signOffNameInput: document.getElementById('signOffNameInput'),
  connectGmailBtn: document.getElementById('connectGmailBtn'),
  disconnectGmailBtn: document.getElementById('disconnectGmailBtn'),
  loadDemoBtn: document.getElementById('loadDemoBtn'),
  connectionStatusPill: document.getElementById('connectionStatusPill'),
  originDisplay: document.getElementById('originDisplay'),
  scopeListDisplay: document.getElementById('scopeListDisplay'),
  toastContainer: document.getElementById('toastContainer'),
};

function showToast(message, variant = 'info') {
  const toast = document.createElement('div');
  toast.className = `toast toast-${variant}`;
  toast.setAttribute('role', 'status');
  toast.textContent = message;
  el.toastContainer.appendChild(toast);
  requestAnimationFrame(() => toast.classList.add('visible'));
  setTimeout(() => {
    toast.classList.remove('visible');
    setTimeout(() => toast.remove(), 260);
  }, 3600);
}

function schedulePersist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveWorkspaceState(state);
  }, 180);
}

async function persistNow() {
  clearTimeout(saveTimer);
  await saveWorkspaceState(state);
}

function formatUkDateTime(isoOrMs) {
  if (!isoOrMs) return '';
  const d = new Date(isoOrMs);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getInitials(name = '') {
  const parts = String(name || '')
    .replace(/[^A-Za-z\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function getLocalDateKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isPastMorningRefreshTime(timeStr = '06:30', now = new Date()) {
  const [hStr, mStr] = String(timeStr || '06:30').split(':');
  const targetH = Number(hStr) || 6;
  const targetM = Number(mStr) || 30;
  return now.getHours() > targetH || (now.getHours() === targetH && now.getMinutes() >= targetM);
}

function renderStatusHeader() {
  const syncStamp = state.syncedAt ? formatUkDateTime(state.syncedAt) : 'Not synced yet';
  const modeLabel = state.mode === 'gmail' ? `Gmail (${state.userEmail || 'Connected'})` : 'Preview Mode (Sample Inbox)';
  el.syncStatusText.textContent = isSyncing
    ? 'Syncing rolling 7-day inbox…'
    : `${modeLabel} · Last refresh: ${syncStamp}`;

  if (state.mode === 'demo') {
    el.modeBanner.hidden = false;
    el.modeBanner.innerHTML = '';
    const textSpan = document.createElement('span');
    textSpan.textContent = 'Preview Mode is active with sample UK emails so you can test dictation, drafting, and exclusions right away.';
    const setupAction = document.createElement('button');
    setupAction.type = 'button';
    setupAction.className = 'btn btn-inline';
    setupAction.textContent = 'Connect Gmail';
    setupAction.addEventListener('click', openSettingsModal);
    el.modeBanner.append(textSpan, setupAction);
  } else {
    el.modeBanner.hidden = true;
  }

  const activeCount = state.threads.filter((t) => t.status === 'active').length;
  const pendingCount = state.threads.filter((t) => t.status === 'pending').length;
  const noActionCount = state.threads.filter((t) => t.status === 'no_action').length;
  const archivedCount = state.threads.filter((t) => t.status === 'archived').length;
  const relevantExcludedCount = (state.excludedThreads || []).filter(
    (item) => showBulkExcluded || !BULK_EXCLUDED_CATEGORIES.has(item.category)
  ).length;

  el.countActive.textContent = String(activeCount);
  if (el.headerActiveCount) el.headerActiveCount.textContent = String(activeCount);
  el.countPending.textContent = String(pendingCount);
  el.countExcluded.textContent = String(relevantExcludedCount);
  el.countDoneAll.textContent = String(noActionCount + archivedCount);
  el.countNoAction.textContent = String(noActionCount);
  el.countArchived.textContent = String(archivedCount);

  for (const btn of el.tabButtons) {
    const selected = btn.dataset.tab === currentTab;
    btn.classList.toggle('active', selected);
    if (btn.getAttribute('role') === 'tab') {
      btn.setAttribute('aria-selected', String(selected));
    }
  }

  for (const chip of el.doneFilterButtons) {
    chip.classList.toggle('active', chip.dataset.doneFilter === doneFilter);
  }

  el.doneSubBar.hidden = currentTab !== 'done';

  const nonEmptyDrafts = state.threads.filter((t) => String(t.draft || '').trim().length > 0).length;
  el.exportBtn.textContent = nonEmptyDrafts > 0 ? `Export Drafts (${nonEmptyDrafts})` : 'Export Drafts';
}

async function syncHandledLabel(t) {
  const clientId = state?.settings?.googleClientId;
  if (!clientId || !t?.threadId || String(t.threadId).startsWith('demo-')) return;
  const handled = t.status === 'no_action' || t.status === 'archived';
  try {
    await gmailClient.setThreadHandledLabel({ clientId, threadId: t.threadId, handled });
  } catch (err) {
    console.warn('Could not sync TriMail/Handled label:', err);
  }
}

function openDetail(threadId) {
  selectedThreadId = threadId;
  el.listView.hidden = true;
  el.detailView.hidden = false;
  renderDetailView();
  window.scrollTo({ top: 0, behavior: 'instant' });
  try {
    if (!window.history.state || window.history.state.detail !== threadId) {
      window.history.pushState({ detail: threadId }, '');
    }
  } catch {
    // Ignore history errors in restricted contexts
  }
}

function closeDetail() {
  if (dictation.activeThreadId) dictation.stop();
  selectedThreadId = null;
  el.detailView.hidden = true;
  el.detailView.innerHTML = '';
  el.listView.hidden = false;
  renderAll();
}

async function promoteExcludedThread(item) {
  let thread = state.threads.find((t) => t.threadId === item.threadId);
  if (thread) {
    thread.status = 'active';
  } else {
    thread = {
      threadId: item.threadId,
      latestMessageId: item.latestMessageId || '',
      messageIdHeader: item.messageIdHeader || '',
      referencesHeader: item.referencesHeader || '',
      senderName: item.senderName || item.senderEmail || 'Unknown sender',
      senderEmail: item.senderEmail || '',
      replyToEmail: item.senderEmail || '',
      toRaw: '',
      ccRaw: '',
      subject: item.subject || '(No subject)',
      dateIso: item.dateIso || new Date().toISOString(),
      dateMs: item.dateMs || Date.now(),
      summary: item.reason ? `Promoted from Excluded (${item.category}): ${item.reason}` : item.subject,
      snippet: item.snippet || '',
      bodyPreview: item.bodyPreview || '',
      status: 'active',
      notes: '',
      draft: '',
      gmailDraftId: '',
      gmailDraftSavedAt: '',
    };
    state.threads.unshift(thread);
  }

  state.excludedThreads = (state.excludedThreads || []).filter((e) => e.threadId !== item.threadId);
  currentTab = 'active';
  await persistNow();
  showToast(`Moved "${thread.senderName}" to Active — ready to reply.`, 'success');
  openDetail(thread.threadId);

  // If connected to Gmail and body is missing, fetch the full email body in the background
  if (state.mode === 'gmail' && state.settings.googleClientId && !thread.bodyPreview && !String(thread.threadId).startsWith('demo-')) {
    try {
      const full = await gmailClient.fetchSingleThreadFull(state.settings.googleClientId, thread.threadId);
      if (full) {
        thread.latestMessageId = full.latestMessageId || thread.latestMessageId;
        thread.messageIdHeader = full.messageIdHeader || thread.messageIdHeader;
        thread.referencesHeader = full.referencesHeader || thread.referencesHeader;
        thread.snippet = full.snippet || thread.snippet;
        thread.bodyPreview = (full.bodyText || full.snippet || '').slice(0, 2400);
        if (full.snippet) thread.summary = full.snippet;
        await persistNow();
        if (selectedThreadId === thread.threadId) renderDetailView();
      }
    } catch {
      // Non-fatal: user can still reply immediately
    }
  }
}

function createEmailListRow(thread) {
  const row = document.createElement('button');
  row.type = 'button';
  row.className = 'm3-email-row';
  row.dataset.threadId = thread.threadId;

  const top = document.createElement('div');
  top.className = 'm3-row-top';

  const sender = document.createElement('span');
  sender.className = 'm3-row-sender';
  sender.textContent = thread.senderName || thread.senderEmail || 'Unknown sender';

  const dateSpan = document.createElement('time');
  dateSpan.className = 'm3-row-date';
  dateSpan.dateTime = thread.dateIso;
  dateSpan.textContent = formatUkDateTime(thread.dateIso);

  top.append(sender, dateSpan);

  const subject = document.createElement('div');
  subject.className = 'm3-row-subject';
  subject.textContent = thread.subject || '(No subject)';

  const bottom = document.createElement('div');
  bottom.className = 'm3-row-bottom';

  const preview = document.createElement('span');
  preview.className = 'm3-row-preview';
  preview.textContent = thread.summary || thread.snippet || '';
  bottom.append(preview);

  if (thread.gmailSentAt) {
    const pill = document.createElement('span');
    pill.className = 'm3-status-pill sent';
    pill.textContent = 'Sent';
    bottom.append(pill);
  } else if (thread.gmailDraftId || String(thread.draft || '').trim()) {
    const pill = document.createElement('span');
    pill.className = 'm3-status-pill draft';
    pill.textContent = thread.gmailDraftId ? 'Gmail Draft' : 'Draft';
    bottom.append(pill);
  } else if (thread.status === 'pending') {
    const pill = document.createElement('span');
    pill.className = 'm3-status-pill pending';
    pill.textContent = 'Pending';
    bottom.append(pill);
  } else if (thread.status === 'no_action') {
    const pill = document.createElement('span');
    pill.className = 'm3-status-pill';
    pill.textContent = 'No Action';
    bottom.append(pill);
  }

  row.append(top, subject, bottom);
  row.addEventListener('click', () => openDetail(thread.threadId));
  return row;
}

function renderDetailView() {
  const thread = state.threads.find((t) => t.threadId === selectedThreadId);
  if (!thread) {
    closeDetail();
    return;
  }

  el.detailView.innerHTML = '';

  // 1. Sticky M3 Detail Top Bar
  const topbar = document.createElement('header');
  topbar.className = 'm3-detail-topbar';

  const topbarInner = document.createElement('div');
  topbarInner.className = 'm3-detail-topbar-inner';

  const backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.className = 'm3-icon-btn';
  backBtn.setAttribute('aria-label', 'Back to list');
  backBtn.textContent = '←';
  backBtn.addEventListener('click', closeDetail);

  const statusActions = document.createElement('div');
  statusActions.className = 'm3-detail-status-actions';

  const pendBtn = document.createElement('button');
  pendBtn.type = 'button';
  pendBtn.className = `m3-pill-subtle${thread.status === 'pending' ? ' active-state' : ''}`;
  pendBtn.textContent = thread.status === 'pending' ? 'Move to Active' : 'Pend';

  const noActionBtn = document.createElement('button');
  noActionBtn.type = 'button';
  noActionBtn.className = 'm3-pill-subtle';
  noActionBtn.textContent = thread.status === 'no_action' ? 'Move to Active' : 'No Action';

  const archiveBtn = document.createElement('button');
  archiveBtn.type = 'button';
  archiveBtn.className = 'm3-pill-subtle';
  archiveBtn.textContent = thread.status === 'archived' ? 'Reopen' : 'Archive';

  statusActions.append(pendBtn, noActionBtn, archiveBtn);
  topbarInner.append(backBtn, statusActions);
  topbar.append(topbarInner);

  // 2. Scrollable Body
  const body = document.createElement('main');
  body.className = 'm3-detail-body';

  const header = document.createElement('div');
  header.className = 'm3-detail-header';

  const metaLine = document.createElement('div');
  metaLine.className = 'm3-detail-meta';
  metaLine.textContent = `${thread.senderName} <${thread.senderEmail}> · ${formatUkDateTime(thread.dateIso)}`;

  const subjectEl = document.createElement('h2');
  subjectEl.className = 'm3-detail-subject';
  subjectEl.textContent = thread.subject || '(No subject)';

  header.append(metaLine, subjectEl);

  // Requires Summary Box
  const summaryBox = document.createElement('div');
  summaryBox.className = 'm3-requires-box';

  const summaryLabel = document.createElement('span');
  summaryLabel.className = 'm3-requires-label';
  summaryLabel.textContent = 'Requires';

  const summaryText = document.createElement('p');
  summaryText.className = 'm3-requires-text';
  summaryText.textContent = thread.summary;

  summaryBox.append(summaryLabel, summaryText);

  if (thread.bodyPreview) {
    const origDetails = document.createElement('details');
    origDetails.className = 'original-disclosure';
    const origSummary = document.createElement('summary');
    origSummary.textContent = 'View original email';
    const origBody = document.createElement('p');
    origBody.className = 'original-body';
    origBody.textContent = thread.bodyPreview;
    origDetails.append(origSummary, origBody);
    summaryBox.append(origDetails);
  }

  // Notes + Dictation
  const notesGroup = document.createElement('div');
  notesGroup.className = 'field-group';

  const notesLabelRow = document.createElement('div');
  notesLabelRow.className = 'field-label-row';

  const notesLabel = document.createElement('label');
  const notesId = `notes-${thread.threadId}`;
  notesLabel.htmlFor = notesId;
  notesLabel.className = 'field-label';
  notesLabel.textContent = 'Essence / Notes';

  const dictateBtn = document.createElement('button');
  dictateBtn.type = 'button';
  dictateBtn.className = 'btn-mic';
  dictateBtn.dataset.action = 'dictate';
  dictateBtn.setAttribute('aria-pressed', 'false');
  dictateBtn.textContent = isSpeechRecognitionSupported() ? 'Dictate (en-GB)' : 'Voice (Keyboard)';

  notesLabelRow.append(notesLabel, dictateBtn);

  const interimLine = document.createElement('div');
  interimLine.className = 'dictation-interim';
  interimLine.hidden = true;

  const notesInput = document.createElement('textarea');
  notesInput.id = notesId;
  notesInput.className = 'field-textarea notes-input';
  notesInput.rows = 3;
  notesInput.lang = 'en-GB';
  notesInput.spellcheck = true;
  notesInput.autocapitalize = 'sentences';
  notesInput.placeholder = 'Tap Dictate or type brief notes for Produce Draft…';
  notesInput.value = thread.notes || '';
  notesInput.addEventListener('input', () => {
    thread.notes = notesInput.value;
    schedulePersist();
  });

  notesGroup.append(notesLabelRow, interimLine, notesInput);

  // Reply Composer
  const draftGroup = document.createElement('div');
  draftGroup.className = 'field-group';

  const draftLabelRow = document.createElement('div');
  draftLabelRow.className = 'field-label-row';

  const draftLabel = document.createElement('label');
  const draftId = `draft-${thread.threadId}`;
  draftLabel.htmlFor = draftId;
  draftLabel.className = 'field-label';
  draftLabel.textContent = 'Reply (British English)';

  const draftMetaRight = document.createElement('div');
  draftMetaRight.className = 'draft-meta-right';

  const insertWrapBtn = document.createElement('button');
  insertWrapBtn.type = 'button';
  insertWrapBtn.className = 'btn-chip';
  insertWrapBtn.textContent = '+ Greeting & Sign-off';

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'btn-chip';
  copyBtn.textContent = 'Copy';

  const draftBadge = document.createElement('span');
  draftBadge.className = 'draft-status-badge';
  updateDraftBadge(draftBadge, thread);

  draftMetaRight.append(insertWrapBtn, copyBtn, draftBadge);
  draftLabelRow.append(draftLabel, draftMetaRight);

  const draftInput = document.createElement('textarea');
  draftInput.id = draftId;
  draftInput.className = 'field-textarea draft-output';
  draftInput.rows = 10;
  draftInput.lang = 'en-GB';
  draftInput.spellcheck = true;
  draftInput.autocapitalize = 'sentences';
  draftInput.placeholder = 'Type your reply directly or tap Produce Draft. Greeting & signature are added automatically on send.';
  draftInput.value = thread.draft || '';
  draftInput.addEventListener('input', () => {
    thread.draft = draftInput.value;
    renderStatusHeader();
    schedulePersist();
  });

  const draftHint = document.createElement('p');
  draftHint.className = 'field-hint';
  draftHint.textContent = 'Spellcheck enabled (en-GB) · Greeting & signature added automatically when saving or sending.';

  draftGroup.append(draftLabelRow, draftInput, draftHint);
  body.append(header, summaryBox, notesGroup, draftGroup);

  // 3. Sticky M3 Bottom Action Bar
  const bottomBar = document.createElement('footer');
  bottomBar.className = 'm3-detail-bottom-bar';

  const bottomInner = document.createElement('div');
  bottomInner.className = 'm3-detail-bottom-inner';

  const leftActions = document.createElement('div');
  leftActions.className = 'm3-action-group-left';

  const produceBtn = document.createElement('button');
  produceBtn.type = 'button';
  produceBtn.className = 'btn btn-secondary';
  produceBtn.textContent = 'Produce Draft';

  const saveDraftBtn = document.createElement('button');
  saveDraftBtn.type = 'button';
  saveDraftBtn.className = 'btn btn-tonal';
  saveDraftBtn.textContent = thread.gmailDraftId ? 'Update Draft' : 'Save Draft';

  const sendBtn = document.createElement('button');
  sendBtn.type = 'button';
  sendBtn.className = 'btn btn-send';
  sendBtn.textContent = thread.gmailSentAt ? 'Send Again' : 'Send Email';

  leftActions.append(produceBtn, saveDraftBtn);
  bottomInner.append(leftActions, sendBtn);
  bottomBar.append(bottomInner);

  // Wire handlers
  dictateBtn.addEventListener('click', () => {
    const started = dictation.start({
      threadId: thread.threadId,
      onFinalText: (chunk) => {
        const existing = notesInput.value.trim();
        const combined = existing ? `${existing} ${chunk}` : chunk;
        notesInput.value = combined;
        thread.notes = combined;
        schedulePersist();
      },
      onInterimText: (interim) => {
        if (interim) {
          interimLine.hidden = false;
          interimLine.textContent = `Listening (en-GB): ${interim}`;
        } else {
          interimLine.hidden = true;
          interimLine.textContent = '';
        }
      },
      onStateChange: ({ listening }) => {
        dictateBtn.classList.toggle('recording', listening);
        dictateBtn.setAttribute('aria-pressed', String(listening));
        dictateBtn.textContent = listening ? 'Stop Dictation' : 'Dictate (en-GB)';
        if (!listening) {
          interimLine.hidden = true;
          interimLine.textContent = '';
        }
      },
      onError: (msg) => showToast(msg, 'warn'),
    });
    if (started) notesInput.focus();
  });

  produceBtn.addEventListener('click', async () => {
    const notesText = notesInput.value.trim();
    if (!notesText) {
      showToast('Add brief notes or dictate before producing a draft.', 'warn');
      notesInput.focus();
      return;
    }

    produceBtn.disabled = true;
    const originalLabel = produceBtn.textContent;
    produceBtn.textContent = 'Drafting…';

    try {
      const result = await produceBritishDraft({
        senderName: thread.senderName,
        senderEmail: thread.replyToEmail || thread.senderEmail,
        subject: thread.subject,
        summary: thread.summary,
        notes: notesText,
        geminiApiKey: state.settings.geminiApiKey,
        signOffName: state.settings.signOffName || 'David McAughtry',
      });

      thread.draft = result.draft;
      thread.draftEngine = result.engine;
      draftInput.value = result.draft;
      updateDraftBadge(draftBadge, thread);
      renderStatusHeader();
      await persistNow();

      if (result.warning) {
        showToast(`Draft ready (local composer: ${result.warning})`, 'warn');
      } else {
        showToast('British English draft ready.', 'success');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to produce draft.', 'error');
    } finally {
      produceBtn.disabled = false;
      produceBtn.textContent = originalLabel;
    }
  });

  copyBtn.addEventListener('click', async () => {
    const draftText = draftInput.value.trim();
    if (!draftText) {
      showToast('Nothing to copy yet.', 'warn');
      return;
    }
    try {
      await navigator.clipboard.writeText(draftText);
      showToast('Reply copied to clipboard.', 'success');
    } catch {
      draftInput.select();
      document.execCommand('copy');
      showToast('Reply copied to clipboard.', 'success');
    }
  });

  insertWrapBtn.addEventListener('click', () => {
    const signOffName = state.settings.signOffName || 'David McAughtry';
    const current = draftInput.value.trim();
    if (!current) {
      const greeting = buildSalutation(thread.senderName, thread.replyToEmail || thread.senderEmail);
      const template = `${greeting}\n\n\n\nKind regards,\n${signOffName}`;
      draftInput.value = template;
      thread.draft = template;
      renderStatusHeader();
      schedulePersist();
      draftInput.focus();
      const cursorPos = greeting.length + 2;
      draftInput.setSelectionRange(cursorPos, cursorPos);
      return;
    }

    const wrapped = ensureGreetingAndSignature(current, {
      senderName: thread.senderName,
      senderEmail: thread.replyToEmail || thread.senderEmail,
      signOffName,
    });
    draftInput.value = wrapped;
    thread.draft = wrapped;
    renderStatusHeader();
    schedulePersist();
    draftInput.focus();
  });

  saveDraftBtn.addEventListener('click', async () => {
    const rawDraftText = draftInput.value.trim();
    if (!rawDraftText) {
      showToast('Write or produce a reply before saving to Gmail Drafts.', 'warn');
      return;
    }

    if (state.mode !== 'gmail' || !state.settings.googleClientId) {
      showToast('Connect Gmail in Settings to save directly to Gmail Drafts.', 'warn');
      openSettingsModal();
      return;
    }

    saveDraftBtn.disabled = true;
    const prevLabel = saveDraftBtn.textContent;
    saveDraftBtn.textContent = 'Saving…';

    try {
      if (!state.gmailStyleProfile?.signatureHtml) {
        try {
          const detected = await gmailClient.detectGmailStyleProfile(state.settings.googleClientId, { interactive: true });
          if (detected) state.gmailStyleProfile = detected;
        } catch {
          // Non-fatal: fall back to default Gmail HTML styling
        }
      }

      const hasGmailSig = Boolean(state.gmailStyleProfile?.signatureHtml);
      const draftText = ensureGreetingAndSignature(rawDraftText, {
        senderName: thread.senderName,
        senderEmail: thread.replyToEmail || thread.senderEmail,
        signOffName: state.settings.signOffName || 'David McAughtry',
        includeSignOff: !hasGmailSig,
      });
      draftInput.value = draftText;
      thread.draft = draftText;

      const fromHeader =
        state.gmailStyleProfile?.fromHeader ||
        (state.userEmail ? `${state.settings.signOffName || 'David McAughtry'} <${state.userEmail}>` : '');

      const saved = await gmailClient.saveToGmailDrafts({
        clientId: state.settings.googleClientId,
        threadId: thread.threadId,
        from: fromHeader,
        to: thread.replyToEmail || thread.senderEmail,
        subject: thread.subject,
        body: draftText,
        inReplyTo: thread.messageIdHeader,
        references: thread.referencesHeader,
        existingDraftId: thread.gmailDraftId,
        styleProfile: state.gmailStyleProfile,
        quote: {
          senderName: thread.senderName,
          senderEmail: thread.senderEmail,
          dateIso: thread.dateIso,
          bodyPreview: thread.bodyPreview || thread.snippet || '',
        },
      });

      thread.gmailDraftId = saved.draftId;
      thread.gmailDraftSavedAt = saved.savedAt;
      saveDraftBtn.textContent = 'Update Draft';
      updateDraftBadge(draftBadge, thread);
      await persistNow();
      showToast('Saved to Gmail Drafts.', 'success');
    } catch (err) {
      saveDraftBtn.textContent = prevLabel;
      showToast(err instanceof Error ? err.message : 'Could not save Gmail draft.', 'error');
    } finally {
      saveDraftBtn.disabled = false;
    }
  });

  sendBtn.addEventListener('click', async () => {
    const rawDraftText = draftInput.value.trim();
    if (!rawDraftText) {
      showToast('Write or produce a reply before sending.', 'warn');
      return;
    }

    if (state.mode !== 'gmail' || !state.settings.googleClientId) {
      showToast('Connect Gmail in Settings to send emails.', 'warn');
      openSettingsModal();
      return;
    }

    const recipient = thread.replyToEmail || thread.senderEmail;
    const confirmed = window.confirm(
      `Send this reply now to ${recipient}?\n\nSubject: Re: ${thread.subject || '(No subject)'}`
    );
    if (!confirmed) return;

    sendBtn.disabled = true;
    const prevLabel = sendBtn.textContent;
    sendBtn.textContent = 'Sending…';

    try {
      if (!state.gmailStyleProfile?.signatureHtml) {
        try {
          const detected = await gmailClient.detectGmailStyleProfile(state.settings.googleClientId, { interactive: true });
          if (detected) state.gmailStyleProfile = detected;
        } catch {
          // Non-fatal: fall back to default Gmail HTML styling
        }
      }

      const hasGmailSig = Boolean(state.gmailStyleProfile?.signatureHtml);
      const draftText = ensureGreetingAndSignature(rawDraftText, {
        senderName: thread.senderName,
        senderEmail: thread.replyToEmail || thread.senderEmail,
        signOffName: state.settings.signOffName || 'David McAughtry',
        includeSignOff: !hasGmailSig,
      });
      draftInput.value = draftText;
      thread.draft = draftText;

      const fromHeader =
        state.gmailStyleProfile?.fromHeader ||
        (state.userEmail ? `${state.settings.signOffName || 'David McAughtry'} <${state.userEmail}>` : '');

      const sent = await gmailClient.sendReply({
        clientId: state.settings.googleClientId,
        threadId: thread.threadId,
        from: fromHeader,
        to: recipient,
        subject: thread.subject,
        body: draftText,
        inReplyTo: thread.messageIdHeader,
        references: thread.referencesHeader,
        styleProfile: state.gmailStyleProfile,
        quote: {
          senderName: thread.senderName,
          senderEmail: thread.senderEmail,
          dateIso: thread.dateIso,
          bodyPreview: thread.bodyPreview || thread.snippet || '',
        },
      });

      thread.gmailSentAt = sent.sentAt;
      thread.gmailSentMessageId = sent.messageId;
      thread.status = 'archived';
      await persistNow();
      showToast(`Email sent to ${recipient}.`, 'success');
      closeDetail();
      await syncHandledLabel(thread);
    } catch (err) {
      sendBtn.textContent = prevLabel;
      showToast(err instanceof Error ? err.message : 'Could not send email.', 'error');
    } finally {
      sendBtn.disabled = false;
    }
  });

  pendBtn.addEventListener('click', async () => {
    if (dictation.activeThreadId === thread.threadId) dictation.stop();
    thread.status = thread.status === 'pending' ? 'active' : 'pending';
    await persistNow();
    showToast(thread.status === 'pending' ? 'Moved to Pending.' : 'Returned to Active.', 'info');
    closeDetail();
  });

  noActionBtn.addEventListener('click', async () => {
    if (dictation.activeThreadId === thread.threadId) dictation.stop();
    thread.status = thread.status === 'no_action' ? 'active' : 'no_action';
    await persistNow();
    showToast(thread.status === 'no_action' ? 'Marked No Action.' : 'Returned to Active.', 'info');
    closeDetail();
    await syncHandledLabel(thread);
  });

  archiveBtn.addEventListener('click', async () => {
    if (dictation.activeThreadId === thread.threadId) dictation.stop();
    thread.status = thread.status === 'archived' ? 'active' : 'archived';
    await persistNow();
    showToast(thread.status === 'archived' ? 'Marked Archived.' : 'Reopened in Active.', 'info');
    closeDetail();
    await syncHandledLabel(thread);
  });

  el.detailView.append(topbar, body, bottomBar);
}

function updateDraftBadge(badgeEl, thread) {
  if (thread.gmailSentAt) {
    badgeEl.hidden = false;
    badgeEl.textContent = 'Sent via Gmail';
    badgeEl.className = 'draft-status-badge saved';
  } else if (thread.gmailDraftId) {
    badgeEl.hidden = false;
    badgeEl.textContent = 'Saved in Gmail Drafts';
    badgeEl.className = 'draft-status-badge saved';
  } else if (String(thread.draft || '').trim()) {
    badgeEl.hidden = false;
    badgeEl.textContent = thread.draftEngine === 'gemini' ? 'Draft ready' : 'Draft ready';
    badgeEl.className = 'draft-status-badge ready';
  } else {
    badgeEl.hidden = true;
    badgeEl.textContent = '';
  }
}

function renderThreadList() {
  if (currentTab === 'excluded') {
    el.threadList.hidden = true;
    el.excludedView.hidden = false;
    return;
  }

  el.threadList.hidden = false;
  el.excludedView.hidden = true;

  const filtered = state.threads.filter((t) => {
    if (currentTab === 'done') {
      if (doneFilter === 'no_action') return t.status === 'no_action';
      if (doneFilter === 'archived') return t.status === 'archived';
      return t.status === 'no_action' || t.status === 'archived';
    }
    return t.status === currentTab;
  });

  el.threadList.innerHTML = '';

  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    const check = document.createElement('div');
    check.className = 'empty-state-check';
    check.setAttribute('aria-hidden', 'true');
    check.textContent = '✓';
    const title = document.createElement('h3');
    const body = document.createElement('p');
    if (currentTab === 'active') {
      title.textContent = 'All caught up';
      body.textContent = 'No unreplied emails from the past 7 days require a response right now.';
    } else if (currentTab === 'pending') {
      title.textContent = 'No Pending threads';
      body.textContent = 'Open any email and tap Pend to park it here for later review.';
    } else {
      title.textContent = 'Nothing in Done yet';
      body.textContent = 'Emails you send, archive, or mark No Action will appear here.';
    }
    empty.append(check, title, body);
    el.threadList.appendChild(empty);
    return;
  }

  const fragment = document.createDocumentFragment();
  for (const thread of filtered) {
    fragment.appendChild(createEmailListRow(thread));
  }
  el.threadList.appendChild(fragment);
}

const BULK_EXCLUDED_CATEGORIES = new Set([
  'Already Answered',
  'Newsletter / Marketing',
  'Automated Alert',
  'eBay Message',
]);

function renderExcludedLog() {
  const allExcluded = state.excludedThreads || [];
  const relevantExcluded = showBulkExcluded
    ? allExcluded
    : allExcluded.filter((item) => !BULK_EXCLUDED_CATEGORIES.has(item.category));

  el.countExcluded.textContent = String(relevantExcluded.length);

  const q = excludedFilterQuery.trim().toLowerCase();
  const visible = q
    ? relevantExcluded.filter(
        (item) =>
          (item.senderName || '').toLowerCase().includes(q) ||
          (item.senderEmail || '').toLowerCase().includes(q) ||
          (item.subject || '').toLowerCase().includes(q) ||
          (item.category || '').toLowerCase().includes(q) ||
          (item.reason || '').toLowerCase().includes(q)
      )
    : relevantExcluded;

  el.excludedList.innerHTML = '';

  if (visible.length === 0) {
    const li = document.createElement('li');
    li.className = 'empty-state';
    const h = document.createElement('h3');
    h.textContent = 'No excluded emails shown';
    const p = document.createElement('p');
    p.textContent = allExcluded.length === 0
      ? 'No threads were excluded in the current 7-day audit.'
      : 'Try ticking "Show newsletters, eBay & automated alerts" or clearing your search.';
    li.append(h, p);
    el.excludedList.appendChild(li);
    return;
  }

  const fragment = document.createDocumentFragment();
  for (const item of visible) {
    const li = document.createElement('li');
    li.className = 'm3-excluded-card';

    const topRow = document.createElement('div');
    topRow.className = 'm3-excluded-top';

    const senderEl = document.createElement('span');
    senderEl.className = 'm3-excluded-sender';
    senderEl.textContent = item.senderName || item.senderEmail || 'Unknown sender';

    const badge = document.createElement('span');
    badge.className = 'm3-excluded-cat';
    badge.textContent = item.category;

    topRow.append(senderEl, badge);

    const subjectEl = document.createElement('div');
    subjectEl.className = 'm3-excluded-subject';
    subjectEl.textContent = item.subject || '(No subject)';

    const reasonEl = document.createElement('div');
    reasonEl.className = 'm3-excluded-reason';
    reasonEl.textContent = `${item.senderEmail ? item.senderEmail + ' · ' : ''}${item.reason}`;

    const actionsRow = document.createElement('div');
    actionsRow.className = 'm3-excluded-actions';

    const dateEl = document.createElement('time');
    dateEl.className = 'm3-excluded-date';
    dateEl.textContent = formatUkDateTime(item.dateIso);

    const promoteBtn = document.createElement('button');
    promoteBtn.type = 'button';
    promoteBtn.className = 'm3-promote-btn';
    promoteBtn.textContent = 'Reply →';
    promoteBtn.addEventListener('click', () => promoteExcludedThread(item));

    actionsRow.append(dateEl, promoteBtn);
    li.append(topRow, subjectEl, reasonEl, actionsRow);
    fragment.appendChild(li);
  }

  el.excludedList.appendChild(fragment);
}

function renderAll() {
  renderStatusHeader();
  renderThreadList();
  renderExcludedLog();
}

async function runSync({ interactive = true, forceDemo = false } = {}) {
  if (isSyncing) return;
  isSyncing = true;
  el.syncErrorBox.hidden = true;
  el.syncErrorBox.textContent = '';
  el.refreshBtn.disabled = true;
  const refreshLabel = el.refreshBtn.querySelector('span');
  if (refreshLabel) refreshLabel.textContent = 'Syncing…';
  renderStatusHeader();

  try {
    if (!forceDemo && state.mode === 'gmail' && state.settings.googleClientId) {
      const result = await gmailClient.syncRollingSevenDays(state.settings.googleClientId, {
        interactive,
        onProgress: (msg) => {
          el.syncStatusText.textContent = msg;
        },
      });

      state.userEmail = result.userEmail;
      state.syncedAt = result.syncedAt;
      state.lastMorningAutoSyncDate = getLocalDateKey();
      state.threads = mergeTriagedThreads(state.threads, result.activeThreads);
      state.excludedThreads = result.excludedThreads;
      try {
        const detectedStyle = await gmailClient.detectGmailStyleProfile(state.settings.googleClientId, {
          interactive: false,
        });
        if (detectedStyle) {
          state.gmailStyleProfile = detectedStyle;
        }
      } catch {
        // Non-fatal: keep existing style profile or defaults
      }
      await persistNow();
      showToast(
        `Synced ${result.evaluatedCount} threads: ${result.activeThreads.length} requiring reply, ${result.excludedThreads.length} excluded.`,
        'success'
      );
    } else {
      const demoEmail = 'david.mcaughtry@example.co.uk';
      const rawDemo = buildDemoRawThreads(demoEmail, Date.now());
      const triaged = triageThreads(rawDemo, { userEmail: demoEmail, nowMs: Date.now() });
      state.mode = 'demo';
      state.userEmail = demoEmail;
      state.syncedAt = triaged.syncedAt;
      state.threads = mergeTriagedThreads(state.threads, triaged.activeThreads);
      state.excludedThreads = triaged.excludedThreads;
      await persistNow();
      showToast(
        `Preview inbox refreshed: ${triaged.activeThreads.length} active, ${triaged.excludedThreads.length} excluded & audited.`,
        'info'
      );
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Sync failed.';
    const errStack = err instanceof Error && err.stack ? ` (${err.stack.split('\n').slice(0, 2).join(' | ').trim()})` : '';
    el.syncErrorBox.hidden = false;
    el.syncErrorBox.textContent = `Sync issue: ${errMsg}${errStack}`;
    showToast(errMsg, 'error');
  } finally {
    isSyncing = false;
    el.refreshBtn.disabled = false;
    const refreshLabel = el.refreshBtn.querySelector('span');
    if (refreshLabel) refreshLabel.textContent = 'Sync';
    renderAll();
  }
}

function exportDraftsToTxt() {
  const content = buildDraftsExportText(state.threads, new Date());
  if (!content) {
    showToast('No non-empty drafts to export yet.', 'warn');
    return;
  }

  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const dateStamp = getLocalDateKey(new Date());
  link.href = url;
  link.download = `daily-email-drafts-${dateStamp}.txt`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast(`Exported drafts to daily-email-drafts-${dateStamp}.txt`, 'success');
}

function openSettingsModal() {
  el.clientIdInput.value = state.settings.googleClientId || '';
  el.geminiKeyInput.value = state.settings.geminiApiKey || '';
  el.morningTimeInput.value = state.settings.morningRefreshTime || '06:30';
  el.signOffNameInput.value = state.settings.signOffName || 'David McAughtry';
  el.originDisplay.textContent = window.location.origin;
  el.scopeListDisplay.textContent = ALLOWED_GMAIL_SCOPES.join('\n');

  const connected = state.mode === 'gmail' && gmailClient.isSignedIn();
  el.connectionStatusPill.textContent = connected
    ? `Connected to ${state.userEmail || 'Gmail'} (Read + Drafts + Send)`
    : state.mode === 'gmail'
      ? 'Gmail configured — tap Connect / Refresh to sign in'
      : 'Currently in Preview Mode (Sample Inbox)';
  el.connectionStatusPill.className = `conn-pill ${connected ? 'connected' : ''}`;

  el.settingsModal.showModal();
}

function closeSettingsModal() {
  if (el.settingsModal.open) el.settingsModal.close();
}

async function handleSettingsSave(event) {
  event.preventDefault();
  state.settings.googleClientId = el.clientIdInput.value.trim();
  state.settings.geminiApiKey = el.geminiKeyInput.value.trim();
  state.settings.morningRefreshTime = el.morningTimeInput.value || '06:30';
  state.settings.signOffName = el.signOffNameInput.value.trim() || 'David McAughtry';
  await persistNow();
  showToast('Settings saved on this device.', 'success');
  closeSettingsModal();
  renderAll();
}

async function handleConnectGmail() {
  const clientId = el.clientIdInput.value.trim();
  if (!clientId) {
    showToast('Paste your Google OAuth Client ID first.', 'warn');
    el.clientIdInput.focus();
    return;
  }
  state.settings.googleClientId = clientId;
  state.settings.geminiApiKey = el.geminiKeyInput.value.trim();
  state.settings.morningRefreshTime = el.morningTimeInput.value || '06:30';
  state.settings.signOffName = el.signOffNameInput.value.trim() || 'David McAughtry';
  state.mode = 'gmail';
  // Clear sample demo threads when switching to real Gmail
  state.threads = state.threads.filter((t) => !String(t.threadId).startsWith('demo-'));
  state.excludedThreads = [];
  await persistNow();
  closeSettingsModal();
  await runSync({ interactive: true });
}

async function handleDisconnectGmail() {
  gmailClient.signOut();
  state.mode = 'demo';
  await persistNow();
  showToast('Disconnected Gmail session.', 'info');
  openSettingsModal();
  renderAll();
}

async function handleResetPreview() {
  state.mode = 'demo';
  state.threads = [];
  state.excludedThreads = [];
  await persistNow();
  closeSettingsModal();
  await runSync({ forceDemo: true });
}

let swRegistration = null;
let reloadingForUpdate = false;

function showUpdateAvailableButton() {
  if (el.updateAppBtn) {
    el.updateAppBtn.textContent = 'Update Available';
    el.updateAppBtn.className = 'btn btn-update-ready btn-sm';
  }
}

function promptOrApplyAppUpdate() {
  if (reloadingForUpdate) return;
  showUpdateAvailableButton();
  const activeTag = document.activeElement?.tagName;
  if (activeTag !== 'TEXTAREA' && activeTag !== 'INPUT') {
    reloadingForUpdate = true;
    window.location.reload();
  }
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    promptOrApplyAppUpdate();
  });

  window.addEventListener('load', async () => {
    try {
      swRegistration = await navigator.serviceWorker.register('./sw.js', { scope: './' });
      swRegistration.update().catch(() => {});
    } catch {
      // Non-fatal in non-secure dev environments
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && swRegistration) {
      swRegistration.update().catch(() => {});
    }
  });
}

async function handleCheckForUpdate() {
  if (!('serviceWorker' in navigator)) {
    window.location.reload();
    return;
  }
  try {
    const reg = swRegistration || (await navigator.serviceWorker.getRegistration('./'));
    if (reg) {
      await reg.update();
      if (reg.waiting) {
        reg.waiting.postMessage({ type: 'SKIP_WAITING' });
        showToast('Applying update…', 'info');
        return;
      }
    }
    showToast('Reloading latest version of Tri-Mail…', 'info');
    setTimeout(() => window.location.reload(), 300);
  } catch {
    window.location.reload();
  }
}

async function init() {
  registerServiceWorker();

  state = await loadWorkspaceState();

  // First run: populate Preview Mode sample queue (strictly blank Notes & Drafts)
  if (state.threads.length === 0 && state.excludedThreads.length === 0 && state.mode === 'demo') {
    const demoEmail = 'david.mcaughtry@example.co.uk';
    const triaged = triageThreads(buildDemoRawThreads(demoEmail, Date.now()), {
      userEmail: demoEmail,
      nowMs: Date.now(),
    });
    state.userEmail = demoEmail;
    state.syncedAt = triaged.syncedAt;
    state.threads = triaged.activeThreads;
    state.excludedThreads = triaged.excludedThreads;
    await persistNow();
  }

  // Tab navigation (both stat tiles and M3 bottom nav bar)
  for (const btn of el.tabButtons) {
    btn.addEventListener('click', () => {
      currentTab = btn.dataset.tab;
      if (selectedThreadId) {
        closeDetail();
      } else {
        renderAll();
      }
      window.scrollTo({ top: 0, behavior: 'instant' });
    });
  }

  // Done sub-filter chips
  for (const chip of el.doneFilterButtons) {
    chip.addEventListener('click', () => {
      doneFilter = chip.dataset.doneFilter;
      renderAll();
    });
  }

  // Browser back button closes detail view cleanly
  window.addEventListener('popstate', () => {
    if (selectedThreadId) {
      closeDetail();
    }
  });

  // Escape key closes detail view on desktop
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && selectedThreadId && !el.settingsModal.open) {
      closeDetail();
    }
  });

  // Global actions
  el.refreshBtn.addEventListener('click', () => runSync({ interactive: true }));
  el.exportBtn.addEventListener('click', exportDraftsToTxt);
  el.settingsBtn.addEventListener('click', openSettingsModal);
  if (el.updateAppBtn) el.updateAppBtn.addEventListener('click', handleCheckForUpdate);
  el.closeSettingsBtn.addEventListener('click', closeSettingsModal);
  el.checkUpdateBtn.addEventListener('click', handleCheckForUpdate);
  el.settingsForm.addEventListener('submit', handleSettingsSave);
  el.connectGmailBtn.addEventListener('click', handleConnectGmail);
  el.disconnectGmailBtn.addEventListener('click', handleDisconnectGmail);
  el.loadDemoBtn.addEventListener('click', handleResetPreview);

  el.excludedSearchInput.addEventListener('input', () => {
    excludedFilterQuery = el.excludedSearchInput.value;
    renderExcludedLog();
  });

  el.showBulkExcludedCheckbox.addEventListener('change', () => {
    showBulkExcluded = el.showBulkExcludedCheckbox.checked;
    renderExcludedLog();
  });

  // Close dialog on backdrop click
  el.settingsModal.addEventListener('click', (event) => {
    if (event.target === el.settingsModal) closeSettingsModal();
  });

  renderAll();

  // Automatic morning refresh check when Gmail is configured and opened after 06:30
  if (
    state.mode === 'gmail' &&
    state.settings.googleClientId &&
    state.lastMorningAutoSyncDate !== getLocalDateKey() &&
    isPastMorningRefreshTime(state.settings.morningRefreshTime)
  ) {
    // Attempt non-intrusive refresh notice (GIS requires user gesture if token expired)
    showToast('Morning queue ready to refresh — tap Refresh / Sync Now to pull the latest 7-day emails.', 'info');
  }
}

init();

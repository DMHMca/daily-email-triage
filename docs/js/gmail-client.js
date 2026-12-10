/**
 * Strict Draft-Only Gmail API Client (Browser PWA via Google Identity Services)
 *
 * Allowed OAuth scopes ONLY:
 * - https://www.googleapis.com/auth/gmail.readonly
 * - https://www.googleapis.com/auth/gmail.compose
 *
 * Strictly NO email-sending capability anywhere in this client.
 */

import { GMAIL_SCOPE_STRING, assertSafeGmailEndpoint, assertSafeScopeString } from './safety.js?v=3.4';
import { triageThreads, ROLLING_WINDOW_DAYS } from './triage-engine.js?v=3.4';

export const TRIMAIL_HANDLED_LABEL = 'TriMail/Handled';

const GMAIL_API_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';

function decodeBase64UrlToUtf8(input = '') {
  if (!input) return '';
  const base64 = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

export function encodeUtf8ToBase64Url(input = '') {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Extracts best plain-text body from a Gmail API message payload tree.
 */
export function extractBodyFromPayload(payload) {
  if (!payload) return '';
  if (payload.mimeType === 'text/plain' && payload.body?.data) {
    return decodeBase64UrlToUtf8(payload.body.data);
  }
  if (Array.isArray(payload.parts)) {
    for (const part of payload.parts) {
      if (part.mimeType === 'text/plain' && part.body?.data) {
        return decodeBase64UrlToUtf8(part.body.data);
      }
    }
    for (const part of payload.parts) {
      const nested = extractBodyFromPayload(part);
      if (nested) return nested;
    }
  }
  if (payload.body?.data) {
    return decodeBase64UrlToUtf8(payload.body.data);
  }
  return '';
}

/**
 * Extracts text/html body from a Gmail API message payload tree.
 */
export function extractHtmlFromPayload(payload) {
  if (!payload) return '';
  if (payload.mimeType === 'text/html' && payload.body?.data) {
    return decodeBase64UrlToUtf8(payload.body.data);
  }
  if (Array.isArray(payload.parts)) {
    for (const part of payload.parts) {
      if (part.mimeType === 'text/html' && part.body?.data) {
        return decodeBase64UrlToUtf8(part.body.data);
      }
    }
    for (const part of payload.parts) {
      const nested = extractHtmlFromPayload(part);
      if (nested) return nested;
    }
  }
  return '';
}

function escapeHtml(text = '') {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function htmlToPlainText(html = '') {
  return String(html || '')
    .replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, label) => {
      const cleanLabel = String(label || '').replace(/<[^>]+>/g, '').trim();
      if (!cleanLabel || cleanLabel.toLowerCase() === href.toLowerCase()) return href;
      return `${cleanLabel} (${href})`;
    })
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:div|p|tr|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractBalancedDivByClass(html, className) {
  const startRx = new RegExp(`<div\\b[^>]*class=["'][^"']*\\b${className}\\b[^"']*["'][^>]*>`, 'i');
  const match = startRx.exec(html);
  if (!match) return '';

  const startIdx = match.index;
  const tagRx = /<\/?div\b[^>]*>/gi;
  tagRx.lastIndex = startIdx;
  let depth = 0;
  let m;
  while ((m = tagRx.exec(html)) !== null) {
    if (m[0].startsWith('</')) {
      depth -= 1;
      if (depth === 0) {
        return html.slice(startIdx, tagRx.lastIndex);
      }
    } else {
      depth += 1;
    }
  }
  return '';
}

/**
 * Inspects recent Gmail Sent messages to detect David's exact From header,
 * HTML font styling, and Gmail signature block automatically.
 */
export function extractSenderProfileFromSentMessages(messages = []) {
  const profile = {
    fromHeader: '',
    fontFamily: 'Arial, Helvetica, sans-serif',
    fontSize: 'small',
    textColor: '#222222',
    signatureHtml: '',
    signatureText: '',
    detectedAt: new Date().toISOString(),
  };

  let fontDetected = false;

  for (const msg of messages) {
    const headers = msg?.payload?.headers || msg?.headers || [];
    const fromVal = Array.isArray(headers)
      ? headers.find((h) => String(h.name || '').toLowerCase() === 'from')?.value || ''
      : headers.From || headers.from || '';

    if (fromVal && (!profile.fromHeader || (fromVal.includes('<') && !profile.fromHeader.includes('<')))) {
      profile.fromHeader = fromVal.trim();
    }

    const html = msg?.htmlBody ?? extractHtmlFromPayload(msg?.payload);
    if (!html) continue;

    if (!profile.signatureHtml) {
      const sig = extractBalancedDivByClass(html, 'gmail_signature');
      if (sig) {
        profile.signatureHtml = sig;
        profile.signatureText = htmlToPlainText(sig);
      }
    }

    if (!fontDetected) {
      // Strip quoted thread and signature so we inspect the user's own prose styling
      const quoteIdx = html.search(/class=["'][^"']*gmail_quote/i);
      const sigIdx = html.search(/class=["'][^"']*gmail_signature/i);
      const cutAt = [quoteIdx, sigIdx].filter((i) => i > 0).sort((a, b) => a - b)[0];
      const ownHtml = cutAt ? html.slice(0, cutAt) : html;

      const fontFamMatch = ownHtml.match(/font-family\s*:\s*([^;"']+)/i);
      const fontFaceMatch = ownHtml.match(/<font[^>]*\bface=["']([^"']+)["']/i);
      const fontSizeMatch = ownHtml.match(/font-size\s*:\s*([^;"']+)/i);
      const colorMatch = ownHtml.match(/(?:^|[;\s"'])color\s*:\s*(#[0-9a-f]{3,6}|rgb\([^)]+\))/i);

      if (fontFamMatch?.[1]) {
        profile.fontFamily = fontFamMatch[1].trim();
        fontDetected = true;
      } else if (fontFaceMatch?.[1]) {
        profile.fontFamily = fontFaceMatch[1].trim();
        fontDetected = true;
      }
      if (fontSizeMatch?.[1]) {
        profile.fontSize = fontSizeMatch[1].trim();
      }
      if (colorMatch?.[1]) {
        profile.textColor = colorMatch[1].trim();
      }
    }
  }

  return profile;
}

function formatQuotedHeaderDate(dateIso) {
  try {
    const d = new Date(dateIso);
    if (Number.isNaN(d.getTime())) return '';
    return new Intl.DateTimeFormat('en-GB', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(d);
  } catch {
    return '';
  }
}

/**
 * Builds an RFC 2822 UTF-8 multipart/alternative (plain + Gmail HTML) MIME message
 * matching the user's detected From header, font, signature, and quoted reply style.
 */
export function buildDraftMimeMessage({
  from = '',
  to,
  subject,
  body,
  inReplyTo = '',
  references = '',
  styleProfile = null,
  quote = null,
}) {
  const replySubject = /^re:/i.test(subject || '') ? subject : `Re: ${subject || '(No subject)'}`;
  const encodedSubject = /[^\x20-\x7E]/.test(replySubject)
    ? `=?UTF-8?B?${btoa(unescape(encodeURIComponent(replySubject)))}?=`
    : replySubject;

  const fromHeader = String(from || styleProfile?.fromHeader || '').trim();
  const fontFamily = styleProfile?.fontFamily || 'Arial, Helvetica, sans-serif';
  const fontSize = styleProfile?.fontSize || 'small';
  const textColor = styleProfile?.textColor || '#222222';
  const signatureHtml = String(styleProfile?.signatureHtml || '').trim();
  const signatureText = String(styleProfile?.signatureText || '').trim();

  const bodyNormalized = String(body || '').replace(/\r\n/g, '\n').trim();
  const bodyAlreadyHasSig =
    signatureText &&
    bodyNormalized.toLowerCase().includes(signatureText.split('\n')[0].trim().toLowerCase());

  // 1. Plain-text part
  const plainParts = [bodyNormalized];
  if (signatureText && !bodyAlreadyHasSig) {
    plainParts.push(`-- \n${signatureText}`);
  }
  if (quote?.bodyPreview) {
    const qDate = formatQuotedHeaderDate(quote.dateIso);
    const qSender = quote.senderEmail ? `${quote.senderName || ''} <${quote.senderEmail}>`.trim() : (quote.senderName || 'Sender');
    const quotedLines = String(quote.bodyPreview)
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((l) => `> ${l}`)
      .join('\n');
    plainParts.push(`On ${qDate || 'earlier'}, ${qSender} wrote:\n${quotedLines}`);
  }
  const plainBody = plainParts.join('\n\n');

  // 2. HTML part (matches standard Gmail HTML structure & typography)
  const htmlParagraphs = bodyNormalized
    .split(/\n{2,}/)
    .map((para) => {
      const inner = escapeHtml(para).replace(/\n/g, '<br>');
      return `<div style="margin:0 0 12px 0;">${inner}</div>`;
    })
    .join('');

  let htmlSignature = '';
  if (signatureHtml && !bodyAlreadyHasSig) {
    htmlSignature = `<br clear="all"><div class="gmail_signature_prefix">-- </div>${signatureHtml}`;
  }

  let htmlQuote = '';
  if (quote?.bodyPreview) {
    const qDate = escapeHtml(formatQuotedHeaderDate(quote.dateIso) || 'earlier');
    const qSender = escapeHtml(
      quote.senderEmail ? `${quote.senderName || ''} <${quote.senderEmail}>`.trim() : (quote.senderName || 'Sender')
    );
    const qBodyHtml = escapeHtml(quote.bodyPreview).replace(/\r?\n/g, '<br>');
    htmlQuote =
      `<br><div class="gmail_quote">` +
      `<div dir="ltr" class="gmail_attr">On ${qDate}, ${qSender} wrote:<br></div>` +
      `<blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex">${qBodyHtml}</blockquote>` +
      `</div>`;
  }

  const htmlBody =
    `<div dir="ltr" style="font-family:${escapeHtml(fontFamily)};font-size:${escapeHtml(fontSize)};color:${escapeHtml(textColor)};line-height:1.5;">` +
    `${htmlParagraphs}${htmlSignature}${htmlQuote}</div>`;

  const boundary = `trimail_alt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

  const lines = [];
  if (fromHeader) {
    const encodedFrom = /[^\x20-\x7E]/.test(fromHeader)
      ? `=?UTF-8?B?${btoa(unescape(encodeURIComponent(fromHeader)))}?=`
      : fromHeader;
    lines.push(`From: ${encodedFrom}`);
  }
  lines.push(
    `To: ${to}`,
    `Subject: ${encodedSubject}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`
  );

  if (inReplyTo) {
    lines.push(`In-Reply-To: ${inReplyTo}`);
    const refChain = references ? `${references} ${inReplyTo}` : inReplyTo;
    lines.push(`References: ${refChain}`);
  }

  lines.push(
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: 8bit',
    '',
    plainBody.replace(/\r?\n/g, '\r\n'),
    '',
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: 8bit',
    '',
    htmlBody.replace(/\r?\n/g, '\r\n'),
    '',
    `--${boundary}--`
  );

  return lines.join('\r\n');
}

export class SafeGmailClient {
  constructor() {
    this.accessToken = '';
    this.tokenExpiresAt = 0;
    this.userEmail = '';
    this.clientId = '';
    this.tokenClient = null;
    this.handledLabelId = '';
    this._restoreCachedToken();
  }

  _restoreCachedToken() {
    try {
      const saved = JSON.parse(localStorage.getItem('trimail_token_v1') || 'null');
      if (saved?.accessToken && Number(saved.tokenExpiresAt) > Date.now() + 30_000) {
        this.accessToken = saved.accessToken;
        this.tokenExpiresAt = Number(saved.tokenExpiresAt);
        this.clientId = saved.clientId || '';
      }
    } catch {
      // Ignore storage errors
    }
  }

  _persistCachedToken() {
    try {
      if (this.accessToken && this.tokenExpiresAt > Date.now()) {
        localStorage.setItem('trimail_token_v1', JSON.stringify({
          accessToken: this.accessToken,
          tokenExpiresAt: this.tokenExpiresAt,
          clientId: this.clientId,
        }));
      } else {
        localStorage.removeItem('trimail_token_v1');
      }
    } catch {
      // Ignore storage errors
    }
  }

  isSignedIn() {
    return Boolean(this.accessToken && Date.now() < this.tokenExpiresAt - 30_000);
  }

  signOut() {
    if (this.accessToken && window.google?.accounts?.oauth2?.revoke) {
      try {
        window.google.accounts.oauth2.revoke(this.accessToken, () => {});
      } catch {
        // Ignore revoke error
      }
    }
    this.accessToken = '';
    this.tokenExpiresAt = 0;
    this.userEmail = '';
    this._persistCachedToken();
  }

  async ensureAuthorized(clientId, { interactive = true } = {}) {
    const trimmedId = String(clientId || '').trim();
    if (!trimmedId) {
      throw new Error('Please enter your Google OAuth Client ID in Settings first.');
    }

    if (this.isSignedIn() && this.clientId === trimmedId) {
      return this.accessToken;
    }

    if (!window.google?.accounts?.oauth2?.initTokenClient) {
      throw new Error('Google Identity Services script is still loading or blocked. Please check your internet connection and retry.');
    }

    // Enforce strict scope whitelist before requesting OAuth token
    assertSafeScopeString(GMAIL_SCOPE_STRING);

    this.clientId = trimmedId;

    return new Promise((resolve, reject) => {
      this.tokenClient = window.google.accounts.oauth2.initTokenClient({
        client_id: trimmedId,
        scope: GMAIL_SCOPE_STRING,
        hint: 'd.mcaughtry@gmail.com',
        callback: (response) => {
          if (response.error) {
            reject(new Error(response.error_description || `Google sign-in failed (${response.error}).`));
            return;
          }
          // Double-check returned granted scopes never escalate beyond allowed list
          if (response.scope) {
            try {
              assertSafeScopeString(response.scope);
            } catch (safetyErr) {
              this.accessToken = '';
              this._persistCachedToken();
              reject(safetyErr);
              return;
            }
          }
          this.accessToken = response.access_token;
          this.tokenExpiresAt = Date.now() + Number(response.expires_in || 3600) * 1000;
          this._persistCachedToken();
          resolve(this.accessToken);
        },
        error_callback: (err) => {
          reject(new Error(err?.message || 'Google sign-in popup was closed or blocked.'));
        },
      });

      this.tokenClient.requestAccessToken({
        prompt: interactive ? '' : 'none',
        hint: 'd.mcaughtry@gmail.com',
      });
    });
  }

  async safeFetch(path, options = {}, attempt = 0) {
    const method = (options.method || 'GET').toUpperCase();
    const url = path.startsWith('http') ? path : `${GMAIL_API_BASE}${path}`;

    // Runtime guard: blocks ANY email-sending endpoint or unapproved HTTP verb
    assertSafeGmailEndpoint(method, url);

    if (!this.accessToken) {
      throw new Error('Not connected to Gmail. Please connect in Settings first.');
    }

    const res = await fetch(url, {
      ...options,
      method,
      signal: options.signal || (typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined),
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
    });

    if (res.status === 401) {
      this.accessToken = '';
      this.tokenExpiresAt = 0;
      throw new Error('Your Gmail session expired. Tap "Refresh / Sync Now" to reconnect.');
    }

    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      try {
        const errJson = await res.json();
        detail = errJson?.error?.message || detail;
      } catch {
        // Ignore parse error
      }

      const isQuotaError =
        res.status === 429 ||
        (res.status === 403 && /quota|rate\s*limit|user-?rate/i.test(detail));

      if (isQuotaError && attempt < 3) {
        const delayMs = 1500 * Math.pow(2, attempt);
        await new Promise((r) => setTimeout(r, delayMs));
        return this.safeFetch(path, options, attempt + 1);
      }

      throw new Error(`Gmail API error: ${detail}`);
    }

    return res.json();
  }

  async fetchProfile() {
    const data = await this.safeFetch('/profile', { method: 'GET' });
    this.userEmail = String(data.emailAddress || '').toLowerCase();
    return this.userEmail;
  }

  /**
   * Fetches all threads from the rolling past 7 days (excluding spam/trash),
   * evaluates every thread through the strict exclusion rules, and returns
   * { activeThreads, excludedThreads, syncedAt, userEmail }.
   */
  async syncRollingSevenDays(clientId, { interactive = true, onProgress } = {}) {
    await this.ensureAuthorized(clientId, { interactive });
    onProgress?.('Checking Gmail profile…');
    const userEmail = await this.fetchProfile();

    onProgress?.(`Fetching Primary Inbox threads from the past ${ROLLING_WINDOW_DAYS} days…`);
    // Restrict strictly to Primary Inbox so Spam, Trash, Archived, Promotions, Social, Updates & Forums are never scanned
    const query = encodeURIComponent(
      `in:inbox category:primary newer_than:${ROLLING_WINDOW_DAYS}d -in:spam -in:trash`
    );
    const listedThreads = [];
    let pageToken = '';

    do {
      const pageParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
      const listData = await this.safeFetch(`/threads?q=${query}&maxResults=100${pageParam}`, { method: 'GET' });
      if (Array.isArray(listData.threads)) {
        for (const t of listData.threads) {
          if (t.id && listedThreads.length < 120) {
            listedThreads.push({ id: t.id, historyId: t.historyId || '' });
          }
        }
      }
      pageToken = listData.nextPageToken || '';
    } while (pageToken && listedThreads.length < 120);

    // Load cached thread evaluations by threadId + historyId so unchanged threads take 0ms
    const cacheKey = `tri_mail_thread_cache_v2_${userEmail}`;
    let threadCache = {};
    try {
      threadCache = JSON.parse(localStorage.getItem(cacheKey) || '{}');
    } catch {
      threadCache = {};
    }

    const toFetchIds = [];
    const cachedActive = [];
    const cachedExcluded = [];

    for (const item of listedThreads) {
      const hit = threadCache[item.id];
      if (hit && hit.historyId && hit.historyId === item.historyId && hit.decision) {
        if (hit.decision === 'include') cachedActive.push(hit.record);
        else cachedExcluded.push(hit.record);
      } else {
        toFetchIds.push(item.id);
      }
    }

    const metadataHeaders = [
      'From', 'To', 'Cc', 'Delivered-To', 'X-Original-To', 'Subject', 'Reply-To', 'List-Unsubscribe', 'List-Id',
      'Precedence', 'Auto-Submitted', 'X-Autoreply', 'X-Auto-Response-Suppress',
      'Message-ID', 'References',
    ]
      .map((h) => `metadataHeaders=${encodeURIComponent(h)}`)
      .join('&');

    // Stage 1: Fetch lightweight metadata ONLY for new/changed threads
    const metaThreads = [];
    const historyByThreadId = new Map(listedThreads.map((t) => [t.id, t.historyId]));
    const batchSize = 8;
    let firstBatchError = '';

    for (let i = 0; i < toFetchIds.length; i += batchSize) {
      const slice = toFetchIds.slice(i, i + batchSize);
      onProgress?.(`Scanning new threads (${Math.min(i + slice.length, toFetchIds.length)}/${toFetchIds.length})…`);
      const batchResults = await Promise.allSettled(
        slice.map((id) =>
          this.safeFetch(`/threads/${encodeURIComponent(id)}?format=metadata&${metadataHeaders}`, { method: 'GET' })
        )
      );

      for (const settled of batchResults) {
        if (settled.status !== 'fulfilled') {
          if (!firstBatchError) firstBatchError = settled.reason?.message || 'Thread fetch failed';
          continue;
        }
        const rawThread = settled.value;
        const messages = (rawThread.messages || []).map((msg) => ({
          id: msg.id,
          dateMs: Number(msg.internalDate || 0),
          labels: msg.labelIds || [],
          headers: msg.payload?.headers || [],
          snippet: msg.snippet || '',
          bodyText: '',
        }));
        metaThreads.push({ id: rawThread.id, messages });
      }
      if (i + batchSize < toFetchIds.length) {
        await new Promise((r) => setTimeout(r, 80));
      }
    }

    if (toFetchIds.length > 0 && metaThreads.length === 0 && cachedActive.length === 0 && cachedExcluded.length === 0) {
      throw new Error(firstBatchError || `Could not load ${toFetchIds.length} threads from Gmail.`);
    }

    onProgress?.('Filtering out receipts, newsletters, CC-only & replied threads…');
    const firstPass = triageThreads(metaThreads, { userEmail, nowMs: Date.now() });

    // Cache metadata-excluded threads immediately
    for (const excl of firstPass.excludedThreads) {
      const hId = historyByThreadId.get(excl.threadId) || '';
      if (hId) threadCache[excl.threadId] = { historyId: hId, decision: 'exclude', record: excl };
    }

    // Stage 2: Fetch full body ONLY for new/changed candidate active threads
    const candidateIds = firstPass.activeThreads.map((t) => t.threadId);
    const fullThreads = [];
    for (let i = 0; i < candidateIds.length; i += batchSize) {
      const slice = candidateIds.slice(i, i + batchSize);
      onProgress?.(`Reading ${Math.min(i + slice.length, candidateIds.length)}/${candidateIds.length} candidate emails…`);
      const batchResults = await Promise.allSettled(
        slice.map((id) => this.safeFetch(`/threads/${encodeURIComponent(id)}?format=full`, { method: 'GET' }))
      );
      for (const settled of batchResults) {
        if (settled.status !== 'fulfilled') continue;
        const rawThread = settled.value;
        const messages = (rawThread.messages || []).map((msg) => ({
          id: msg.id,
          dateMs: Number(msg.internalDate || 0),
          labels: msg.labelIds || [],
          headers: msg.payload?.headers || [],
          snippet: msg.snippet || '',
          bodyText: extractBodyFromPayload(msg.payload),
        }));
        fullThreads.push({ id: rawThread.id, messages });
      }
    }

    const secondPass = triageThreads(fullThreads, { userEmail, nowMs: Date.now() });
    for (const inc of secondPass.activeThreads) {
      const hId = historyByThreadId.get(inc.threadId) || '';
      if (hId) threadCache[inc.threadId] = { historyId: hId, decision: 'include', record: inc };
    }
    for (const excl of secondPass.excludedThreads) {
      const hId = historyByThreadId.get(excl.threadId) || '';
      if (hId) threadCache[excl.threadId] = { historyId: hId, decision: 'exclude', record: excl };
    }

    // Trim cache to listed 7-day threads so it never grows unbounded
    const listedSet = new Set(listedThreads.map((t) => t.id));
    for (const k of Object.keys(threadCache)) {
      if (!listedSet.has(k)) delete threadCache[k];
    }
    try {
      localStorage.setItem(cacheKey, JSON.stringify(threadCache));
    } catch {
      // Ignore storage quota error on cache
    }

    const allActive = [...cachedActive, ...secondPass.activeThreads].sort(
      (a, b) => (b.dateMs || 0) - (a.dateMs || 0)
    );
    const allExcluded = [...cachedExcluded, ...firstPass.excludedThreads, ...secondPass.excludedThreads].sort(
      (a, b) => (b.dateMs || 0) - (a.dateMs || 0)
    );

    return {
      activeThreads: allActive,
      excludedThreads: allExcluded,
      evaluatedCount: listedThreads.length,
      syncedAt: new Date().toISOString(),
      userEmail,
    };
  }

  /**
   * Fetches full details of a single thread (used when promoting an excluded email to Active).
   */
  async fetchSingleThreadFull(clientId, threadId) {
    if (!threadId || String(threadId).startsWith('demo-')) return null;
    await this.ensureAuthorized(clientId, { interactive: true });
    const rawThread = await this.safeFetch(`/threads/${encodeURIComponent(threadId)}?format=full`, { method: 'GET' });
    const messages = (rawThread?.messages || []).map((msg) => ({
      id: msg.id,
      dateMs: Number(msg.internalDate || 0),
      labels: msg.labelIds || [],
      headers: msg.payload?.headers || [],
      snippet: msg.snippet || '',
      bodyText: extractBodyFromPayload(msg.payload),
    }));
    const latest = messages[messages.length - 1];
    if (!latest) return null;
    const getH = (name) =>
      (latest.headers || []).find((h) => String(h.name || '').toLowerCase() === name.toLowerCase())?.value || '';
    return {
      latestMessageId: latest.id || '',
      messageIdHeader: getH('Message-ID') || getH('Message-Id'),
      referencesHeader: getH('References'),
      snippet: latest.snippet || '',
      bodyText: latest.bodyText || '',
    };
  }

  /**
   * Reads recent Sent emails (using gmail.readonly) to auto-detect From header,
   * HTML font styling, and the exact Gmail HTML signature (including hyperlinks).
   */
  async detectGmailStyleProfile(clientId, { interactive = false } = {}) {
    await this.ensureAuthorized(clientId, { interactive });
    const listResp = await this.safeFetch('/messages?q=in:sent&maxResults=8', { method: 'GET' });
    const ids = (listResp?.messages || []).map((m) => m.id).filter(Boolean).slice(0, 6);
    if (ids.length === 0) return null;

    const settled = await Promise.allSettled(
      ids.map((id) => this.safeFetch(`/messages/${encodeURIComponent(id)}?format=full`, { method: 'GET' }))
    );
    const messages = settled
      .filter((r) => r.status === 'fulfilled' && r.value)
      .map((r) => r.value);

    if (messages.length === 0) return null;
    return extractSenderProfileFromSentMessages(messages);
  }

  /**
   * Saves a reply STRICTLY to the Gmail Drafts folder (creates or updates an existing draft).
   * NEVER sends email.
   */
  async saveToGmailDrafts({
    clientId,
    threadId,
    from = '',
    to,
    subject,
    body,
    inReplyTo = '',
    references = '',
    existingDraftId = '',
    styleProfile = null,
    quote = null,
  }) {
    if (!String(body || '').trim()) {
      throw new Error('Draft reply is blank. Produce a draft before saving to Gmail Drafts.');
    }

    await this.ensureAuthorized(clientId, { interactive: true });

    const mime = buildDraftMimeMessage({ from, to, subject, body, inReplyTo, references, styleProfile, quote });
    const raw = encodeUtf8ToBase64Url(mime);
    const payload = {
      message: {
        raw,
        threadId,
      },
    };

    // Strictly creates or updates a Draft resource only (never transmits or dispatches email)
    if (existingDraftId) {
      const updated = await this.safeFetch(`/drafts/${encodeURIComponent(existingDraftId)}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      return {
        draftId: updated.id || existingDraftId,
        savedAt: new Date().toISOString(),
      };
    }

    const created = await this.safeFetch('/drafts', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return {
      draftId: created.id,
      savedAt: new Date().toISOString(),
    };
  }

  /**
   * Sends a reply directly via Gmail API (/messages/send).
   */
  async sendReply({
    clientId,
    threadId,
    from = '',
    to,
    subject,
    body,
    inReplyTo = '',
    references = '',
    styleProfile = null,
    quote = null,
  }) {
    if (!String(body || '').trim()) {
      throw new Error('Draft reply is blank. Produce or write a reply before sending.');
    }

    await this.ensureAuthorized(clientId, { interactive: true });

    const mime = buildDraftMimeMessage({ from, to, subject, body, inReplyTo, references, styleProfile, quote });
    const raw = encodeUtf8ToBase64Url(mime);
    const payload = {
      raw,
      threadId,
    };

    const sent = await this.safeFetch('/messages/send', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return {
      messageId: sent.id || '',
      threadId: sent.threadId || threadId,
      sentAt: new Date().toISOString(),
    };
  }

  /**
   * Finds or creates the TriMail/Handled label in Gmail so handled/no-action state syncs across devices.
   */
  async ensureHandledLabelId(clientId) {
    await this.ensureAuthorized(clientId, { interactive: true });
    if (this.handledLabelId) return this.handledLabelId;

    const listResp = await this.safeFetch('/labels');
    const labels = Array.isArray(listResp?.labels) ? listResp.labels : [];
    const existing = labels.find(
      (l) => String(l.name || '').toLowerCase() === TRIMAIL_HANDLED_LABEL.toLowerCase()
    );
    if (existing?.id) {
      this.handledLabelId = existing.id;
      return this.handledLabelId;
    }

    const created = await this.safeFetch('/labels', {
      method: 'POST',
      body: JSON.stringify({
        name: TRIMAIL_HANDLED_LABEL,
        labelListVisibility: 'labelShow',
        messageListVisibility: 'show',
      }),
    });
    this.handledLabelId = created.id || '';
    return this.handledLabelId;
  }

  /**
   * Adds or removes the TriMail/Handled label on a thread while leaving INBOX completely untouched.
   */
  async setThreadHandledLabel({ clientId, threadId, handled }) {
    if (!threadId || String(threadId).startsWith('demo-')) return false;
    const labelId = await this.ensureHandledLabelId(clientId);
    if (!labelId) return false;

    const body = handled ? { addLabelIds: [labelId] } : { removeLabelIds: [labelId] };
    await this.safeFetch(`/threads/${encodeURIComponent(threadId)}/modify`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    return true;
  }
}

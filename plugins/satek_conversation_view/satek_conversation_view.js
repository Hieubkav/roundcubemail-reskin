/**
 * Satek Gmail-Style Cross-Folder Conversation View
 * Single-owner store managing stacked accordion cards, sandboxed HTML frames,
 * [•••] quote toggles, lazy-loading, and cross-folder per-message actions.
 */
(function () {
    'use strict';

    function escapeHtml(str) {
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function readBootstrapData() {
        var el = document.getElementById('satek-conv-bootstrap');
        if (!el || !el.textContent) {
            return null;
        }
        try {
            var data = JSON.parse(el.textContent);
            if (data && data.enabled && Array.isArray(data.messages) && data.messages.length >= 1) {
                return data;
            }
        } catch (e) {
            return null;
        }
        return null;
    }

    function getParentRc() {
        try {
            if (window.parent && window.parent !== window && window.parent.rcmail) {
                return window.parent.rcmail;
            }
        } catch (e) { /* ignore cross-frame */ }
        return window.rcmail || null;
    }

    function isDarkModeActive() {
        if (document.documentElement.classList.contains('dark-mode')) {
            return true;
        }
        try {
            if (window.parent && window.parent !== window && window.parent.document.documentElement.classList.contains('dark-mode')) {
                return true;
            }
        } catch (e) { /* ignore */ }
        return false;
    }

    function isSatekDarkSkin() {
        var cls = (document.body ? document.body.className : '') + ' ';
        var hrefs = document.querySelectorAll('link[rel="stylesheet"]');
        for (var i = 0; i < hrefs.length; i++) {
            if ((hrefs[i].getAttribute('href') || '').indexOf('satek-dark') !== -1) {
                return true;
            }
        }
        return cls.indexOf('satekd') !== -1;
    }

    function buildIframeCss(dark, satekDark) {
        var accent = satekDark ? (dark ? '#ffa733' : '#d97700') : (dark ? '#6fc2b6' : '#3b7d75');
        var quoteBg = satekDark
            ? (dark ? '#fff5e6' : '#fff7ed')
            : (dark ? '#eef5f4' : '#f1f7f6');
        var quoteText = '#22303a';
        var linkColor = satekDark ? '#b45309' : '#2c6b63';
        var plainSurface = dark ? (satekDark ? '#171412' : '#1b2025') : '#ffffff';
        var plainText = dark ? '#e5ebf0' : '#1f2933';
        var plainQuoteBg = dark ? (satekDark ? 'rgba(255,140,0,0.14)' : 'rgba(111,194,182,0.14)') : quoteBg;
        var plainQuoteText = dark ? '#d5dfe6' : '#475569';
        var btnBg = dark ? '#2a333b' : '#eef1f4';
        var btnText = dark ? '#d8e2ea' : '#475569';
        var btnBorder = dark ? '#3a4652' : '#d5dce2';

        var htmlPadCss = dark ? 'padding:12px 14px;' : 'padding:4px 0;';
        return '<!DOCTYPE html><html><head><meta charset="utf-8"><style>'
            + 'html,body{margin:0;padding:0;background:transparent;font-family:"Be Vietnam Pro",system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;font-size:14px;line-height:1.62;color:' + plainText + ';overflow:hidden;}'
            + 'img{max-width:100%;height:auto;}'
            + 'a{color:' + linkColor + ';text-decoration:underline;text-underline-offset:2px;}'
            + 'pre,.pre{white-space:pre-wrap;word-break:break-word;font-family:"Be Vietnam Pro",system-ui,sans-serif;margin:0;font-size:14px;line-height:1.62;}'
            + '.message-part{padding:2px 0;background:' + plainSurface + ';color:' + plainText + ';}'
            + '.message-part blockquote{margin:8px 0;padding:8px 12px;border:0;border-left:3px solid ' + accent + ';background:' + plainQuoteBg + ';border-radius:0 8px 8px 0;color:' + plainQuoteText + ';font-size:0.93em;}'
            + '.message-htmlpart{background:#ffffff;color:#1f2933;border-radius:8px;' + htmlPadCss + 'overflow-x:auto;}'
            + '.message-htmlpart blockquote{margin:8px 0;padding:8px 12px;border:0;border-left:3px solid ' + accent + ' !important;background:' + quoteBg + ' !important;border-radius:0 8px 8px 0;color:' + quoteText + ' !important;font-size:0.93em;}'
            + '.message-htmlpart blockquote a{color:' + linkColor + ' !important;}'
            + '.message-partheaders{margin:8px 0;padding:8px 12px;background:rgba(127,127,127,0.08);border-radius:6px;font-size:12px;}'
            + '.headers-table td{padding:2px 8px 2px 0;vertical-align:top;}'
            + '.headers-table .header-title{font-weight:600;color:#64748b;white-space:nowrap;}'
            + '.satek-cv-quote-bar{margin:8px 0 2px;display:flex;align-items:center;}'
            + '.satek-cv-quote-btn{display:inline-flex;align-items:center;justify-content:center;height:20px;min-width:30px;padding:0 8px;border-radius:999px;border:1px solid ' + btnBorder + ';background:' + btnBg + ';color:' + btnText + ';font-size:13px;font-weight:700;letter-spacing:1.5px;line-height:1;cursor:pointer;font-family:inherit;transition:filter 120ms ease;}'
            + '.satek-cv-quote-btn:hover{filter:brightness(0.94);}'
            + '.satek-cv-quote-hidden{display:none !important;}'
            + '</style></head><body>';
    }

    function captureInitialDomBody(currentMsg) {
        var msgBody = document.getElementById('messagebody');
        if (!msgBody) {
            return null;
        }
        var clone = msgBody.cloneNode(true);
        // Strip trailing inline attachment blocks already rendered separately below body
        var trailImgs = clone.querySelectorAll('p.image-attachment, fieldset.image-attachment');
        for (var i = 0; i < trailImgs.length; i++) {
            trailImgs[i].parentNode.removeChild(trailImgs[i]);
        }

        var attachEls = document.querySelectorAll('#attachment-list > li');
        var attachments = [];
        for (var j = 0; j < attachEls.length; j++) {
            var li = attachEls[j];
            var link = li.querySelector('a.filename');
            var nameEl = li.querySelector('.attachment-name');
            var sizeEl = li.querySelector('.attachment-size');
            var href = link ? link.getAttribute('href') : '';
            if (!href) {
                continue;
            }
            var mime = (window.rcmail && window.rcmail.env && window.rcmail.env.attachments && window.rcmail.env.attachments[li.id.replace(/^attach/, '')]) || '';
            attachments.push({
                mime_id: li.id.replace(/^attach/, ''),
                name: nameEl ? nameEl.textContent : (link ? link.textContent : ''),
                size: sizeEl ? sizeEl.textContent.replace(/[()]/g, '') : '',
                mimetype: mime,
                class_name: li.className,
                supported: true,
                view_url: href + (href.indexOf('&_frame=') === -1 ? '&_frame=1' : ''),
                download_url: href + (href.indexOf('&_download=') === -1 ? '&_download=1' : ''),
                thumb_url: null,
                empty: li.classList.contains('no-menu')
            });
        }

        var remoteEl = document.getElementById('remote-objects-message');
        var hasRemote = remoteEl ? (remoteEl.style.display !== 'none' || (window.rcmail && window.rcmail.env && !!window.rcmail.env.blockedobjects)) : false;
        var hasHtml = !!clone.querySelector('.message-htmlpart');

        return {
            ok: true,
            id: currentMsg.id,
            mbox: currentMsg.mbox,
            uid: currentMsg.uid,
            is_html: hasHtml,
            body_html: clone.innerHTML,
            has_remote_objects: hasRemote,
            is_safe: !!(window.rcmail && window.rcmail.env && window.rcmail.env.safemode),
            attachments: attachments,
            headers_detail: null
        };
    }

    function initConversationView() {
        var data = readBootstrapData();
        if (!data) {
            return;
        }

        var frameContent = document.querySelector('#layout-content > .frame-content');
        if (!frameContent) {
            return;
        }

        var dark = isDarkModeActive();
        var satekDark = isSatekDarkSkin();

        var state = {
            data: data,
            messages: data.messages,
            bodies: data.preloaded || {},
            loading: {},
            errors: {},
            detailsOpen: {},
            showAllOlder: false,
            activeMenuId: null,
            extwinBtn: document.querySelector('#message-header > .subject a.extwin'),
            inlineComposer: null,
            toast: null
        };

        var toastTimer = null;

        // Preserve initial DOM-rendered body for current message if server skipped duplicating it
        var curId = data.current ? data.current.id : '';
        for (var i = 0; i < state.messages.length; i++) {
            var msg = state.messages[i];
            if (msg.id === curId) {
                var domCaptured = captureInitialDomBody(msg);
                if (domCaptured) {
                    if (state.bodies[curId]) {
                        domCaptured.headers_detail = state.bodies[curId].headers_detail || null;
                        if (!domCaptured.attachments.length && state.bodies[curId].attachments) {
                            domCaptured.attachments = state.bodies[curId].attachments;
                        }
                    }
                    state.bodies[curId] = domCaptured;
                }
                if (state.bodies[curId]) {
                    msg.body_loaded = true;
                }
            } else if (state.bodies[msg.id]) {
                msg.body_loaded = true;
            }
        }

        // Load any other initially expanded unread/last messages immediately
        document.documentElement.classList.add('satek-conv-html');
        document.body.classList.add('satek-conv-active');
        frameContent.innerHTML = '';
        var root = document.createElement('div');
        root.id = 'satek-conv-root';
        root.className = 'satek-conv-root';
        root.innerHTML = '<div class="satek-cv-messages-wrap"></div><div class="satek-cv-composer-slot"></div><div class="satek-cv-toast-slot" role="status" aria-live="polite"></div>';
        frameContent.appendChild(root);

        var messagesWrap = root.querySelector('.satek-cv-messages-wrap');
        var composerSlot = root.querySelector('.satek-cv-composer-slot');
        var toastSlot = root.querySelector('.satek-cv-toast-slot');

        var openIframes = [];
        var composerPreviewIframe = null;

        function getLabel(key, vars) {
            var txt = (data.labels && data.labels[key]) ? data.labels[key] : key;
            if (vars) {
                Object.keys(vars).forEach(function (k) {
                    txt = txt.replace('$' + k, String(vars[k]));
                });
            }
            return txt;
        }

        function formatRecipientCompact(msg) {
            if (msg.flags && msg.flags.draft) {
                return getLabel('draft_badge');
            }
            var myEmail = (window.rcmail && window.rcmail.env && window.rcmail.env.username) ? String(window.rcmail.env.username).toLowerCase() : '';
            var list = (msg.to || []).concat(msg.cc || []);
            if (!list.length) {
                return '';
            }
            var parts = [];
            for (var k = 0; k < Math.min(2, list.length); k++) {
                var item = list[k];
                var mail = (item.email || '').toLowerCase();
                if (myEmail && mail === myEmail) {
                    parts.push(k === 0 ? getLabel('to_me') : 'tôi');
                } else {
                    parts.push(item.name || item.email);
                }
            }
            if (list.length > 2) {
                parts.push('+' + (list.length - 2));
            }
            var text = parts.join(', ');
            if (text.indexOf(getLabel('to_me')) === 0 || text.indexOf('tôi') === 0) {
                return text;
            }
            return getLabel('to_prefix') + ' ' + text;
        }

        function renderBadgeHtml(badges) {
            if (!badges || !badges.length) {
                return '';
            }
            return badges.map(function (b) {
                return '<span class="satek-cv-folder-pill type-' + escapeHtml(b.type || 'custom') + '">' + escapeHtml(b.label) + '</span>';
            }).join('');
        }

        function renderAvatarHtml(msg) {
            var from = msg.from || {};
            var isSelf = Boolean(from.is_self);
            var palette = typeof from.palette === 'string' && from.palette ? from.palette : (isSelf ? 'self' : 'cobalt');
            var safePal = palette.replace(/[^a-z0-9_-]/gi, '') || 'cobalt';
            var cls = 'satek-cv-avatar ' + (isSelf ? 'is-self' : 'is-other av-' + safePal);
            var hue = typeof from.hue === 'number' ? from.hue : 220;
            var style = '--satek-av-hue:' + hue + ';';
            return '<div class="' + cls + '" style="' + style + '" aria-hidden="true">' + escapeHtml(from.initials || '?') + '</div>';
        }

        function renderDetailsTable(msg, bodyData) {
            var det = (bodyData && bodyData.headers_detail) ? bodyData.headers_detail : null;
            var fromVal = det ? det.from : ((msg.from.name ? msg.from.name + ' <' + msg.from.email + '>' : msg.from.email));
            var toVal = det ? det.to : (msg.to || []).map(function (t) { return t.name !== t.email ? t.name + ' <' + t.email + '>' : t.email; }).join(', ');
            var ccVal = det ? det.cc : (msg.cc || []).map(function (t) { return t.name !== t.email ? t.name + ' <' + t.email + '>' : t.email; }).join(', ');
            var dateVal = det && det.date ? det.date : msg.date_full;

            var rows = '';
            if (fromVal) {
                rows += '<tr><th>' + escapeHtml(getLabel('from_label')) + ':</th><td>' + escapeHtml(fromVal) + '</td></tr>';
            }
            if (toVal) {
                rows += '<tr><th>' + escapeHtml(getLabel('to_label')) + ':</th><td>' + escapeHtml(toVal) + '</td></tr>';
            }
            if (ccVal) {
                rows += '<tr><th>' + escapeHtml(getLabel('cc_label')) + ':</th><td>' + escapeHtml(ccVal) + '</td></tr>';
            }
            if (det && det.reply_to) {
                rows += '<tr><th>' + escapeHtml(getLabel('replyto_label')) + ':</th><td>' + escapeHtml(det.reply_to) + '</td></tr>';
            }
            if (dateVal) {
                rows += '<tr><th>' + escapeHtml(getLabel('date_label')) + ':</th><td>' + escapeHtml(dateVal) + '</td></tr>';
            }
            return '<div class="satek-cv-details-box"><table><tbody>' + rows + '</tbody></table></div>';
        }

        function renderAttachmentsHtml(bodyData) {
            if (!bodyData || !bodyData.attachments || !bodyData.attachments.length) {
                return '';
            }
            var cards = bodyData.attachments.map(function (att) {
                var openUrl = att.view_url || att.download_url || '#';
                var dlUrl = att.download_url || att.view_url || '#';
                var thumb = att.thumb_url
                    ? '<img class="satek-cv-att-thumb" src="' + escapeHtml(att.thumb_url) + '" alt="' + escapeHtml(att.name) + '" loading="lazy">'
                    : '<span class="satek-cv-att-icon ' + escapeHtml(att.class_name || '') + '"></span>';
                return '<div class="satek-cv-att-card">'
                    + '<a class="satek-cv-att-main" href="' + escapeHtml(openUrl) + '" target="_blank" rel="noopener noreferrer">'
                    + thumb
                    + '<span class="satek-cv-att-meta"><span class="satek-cv-att-name">' + escapeHtml(att.name) + '</span>'
                    + '<span class="satek-cv-att-size">' + escapeHtml(att.size) + '</span></span></a>'
                    + (dlUrl ? '<a class="satek-cv-att-dl" href="' + escapeHtml(dlUrl) + '" title="' + escapeHtml(getLabel('attachment_download')) + '" aria-label="' + escapeHtml(getLabel('attachment_download')) + '"></a>' : '')
                    + '</div>';
            }).join('');

            return '<div class="satek-cv-attachments">' + cards + '</div>';
        }

        function sanitizeHtmlForSrcdoc(rawHtml) {
            // Strip any <script> tags and inline on* attributes from DOM-captured/washed HTML so sandbox doesn't log warnings
            if (!rawHtml) {
                return '';
            }
            var tpl = document.createElement('template');
            tpl.innerHTML = rawHtml;
            var scripts = tpl.content.querySelectorAll('script');
            for (var s = 0; s < scripts.length; s++) {
                scripts[s].parentNode.removeChild(scripts[s]);
            }
            var allEls = tpl.content.querySelectorAll('*');
            for (var e = 0; e < allEls.length; e++) {
                var attrs = allEls[e].attributes;
                for (var a = attrs.length - 1; a >= 0; a--) {
                    if (/^on/i.test(attrs[a].name)) {
                        allEls[e].removeAttribute(attrs[a].name);
                    }
                }
            }
            return tpl.innerHTML;
        }

        function mountBodyIframe(slot, msg, bodyData) {
            slot.innerHTML = '';
            var iframe = document.createElement('iframe');
            iframe.className = 'satek-cv-frame';
            iframe.setAttribute('sandbox', 'allow-same-origin allow-popups allow-popups-to-escape-sandbox');
            iframe.setAttribute('title', msg.from ? msg.from.name : 'Message');
            iframe.setAttribute('scrolling', 'no');
            iframe.style.height = '60px';

            var docHtml = buildIframeCss(dark, satekDark) + sanitizeHtmlForSrcdoc(bodyData.body_html || '') + '</body></html>';
            iframe.srcdoc = docHtml;

            iframe.addEventListener('load', function () {
                try {
                    var doc = iframe.contentDocument;
                    if (!doc || !doc.body) {
                        return;
                    }

                    // Route mailto links to Roundcube compose; open external links in new tab
                    var links = doc.querySelectorAll('a[href]');
                    for (var l = 0; l < links.length; l++) {
                        var href = links[l].getAttribute('href') || '';
                        if (href.indexOf('mailto:') === 0) {
                            (function (linkEl, addrUrl) {
                                linkEl.addEventListener('click', function (ev) {
                                    var targetRc = getParentRc() || window.rcmail;
                                    var addr = addrUrl.slice(7).split('?')[0];
                                    if (targetRc && typeof targetRc.command === 'function' && addr) {
                                        ev.preventDefault();
                                        targetRc.command('compose', decodeURIComponent(addr), linkEl);
                                    }
                                });
                            })(links[l], href);
                        } else if (href && href.charAt(0) !== '#') {
                            links[l].setAttribute('target', '_blank');
                            links[l].setAttribute('rel', 'noopener noreferrer');
                        }
                    }

                    var lastSyncedH = 0;
                    var syncHeight = function () {
                        if (!doc.documentElement || !doc.body) {
                            return;
                        }
                        var h = Math.max(doc.body.scrollHeight || 0, doc.documentElement.scrollHeight || 0);
                        var targetH = h + 4;
                        if (h > 0 && Math.abs(targetH - lastSyncedH) > 1) {
                            lastSyncedH = targetH;
                            iframe.style.height = targetH + 'px';
                        }
                    };

                    // Add Gmail-style [•••] quote toggle inside iframe DOM
                    setupQuoteToggle(doc, syncHeight);

                    // Watch image loads & DOM resizes
                    var imgs = doc.querySelectorAll('img');
                    for (var g = 0; g < imgs.length; g++) {
                        imgs[g].addEventListener('load', syncHeight);
                        imgs[g].addEventListener('error', syncHeight);
                    }
                    if (typeof ResizeObserver === 'function') {
                        var resizeTimer = null;
                        new ResizeObserver(function () {
                            if (resizeTimer) {
                                clearTimeout(resizeTimer);
                            }
                            resizeTimer = setTimeout(syncHeight, 16);
                        }).observe(doc.body);
                    }
                    syncHeight();
                    setTimeout(syncHeight, 80);
                } catch (err) { /* ignore */ }
            });

            slot.appendChild(iframe);
            openIframes.push({ iframe: iframe, msg: msg, bodyData: bodyData });
        }

        function setupQuoteToggle(doc, onResize) {
            var container = doc.querySelector('.message-htmlpart, .message-part') || doc.body;
            if (!container) {
                return;
            }

            var targets = [];
            // Roundcube wash_html prepends css_prefix (e.g. cvbdd086gmail_quote_container)
            var gmailQuotes = container.querySelectorAll('[class*="gmail_quote_container"], [class*="gmail_quote"], [class*="yahoo_quoted"], [id$="reply-intro"] + blockquote');
            for (var i = 0; i < gmailQuotes.length; i++) {
                var q = gmailQuotes[i];
                if (!q.closest('.satek-cv-quote-hidden') && !isAncestorInList(q, targets)) {
                    targets.push(q);
                }
            }

            if (!targets.length) {
                var blockquotes = container.querySelectorAll('blockquote');
                for (var j = 0; j < blockquotes.length; j++) {
                    var bq = blockquotes[j];
                    // Only collapse top-level blockquotes
                    if (!bq.parentElement || !bq.parentElement.closest('blockquote')) {
                        targets.push(bq);
                    }
                }
            }

            if (!targets.length) {
                return;
            }

            // Include preceding "On ... wrote:" / #reply-intro line with the first quote block when clean
            targets.forEach(function (target, idx) {
                if (target.dataset && target.dataset.satekQuoteInit) {
                    return;
                }
                if (target.dataset) {
                    target.dataset.satekQuoteInit = '1';
                }

                // Do not double-collapse if hide_blockquote plugin already collapsed it
                if (target.querySelector('.blockquote-link') || (target.parentElement && target.parentElement.classList.contains('blockquote-collapsed'))) {
                    return;
                }

                var bar = doc.createElement('div');
                bar.className = 'satek-cv-quote-bar';
                var btn = doc.createElement('button');
                btn.type = 'button';
                btn.className = 'satek-cv-quote-btn';
                btn.textContent = '•••';
                btn.setAttribute('title', getLabel('toggle_quotes'));
                btn.setAttribute('aria-expanded', 'false');
                bar.appendChild(btn);

                var hiddenGroup = [target];
                var prev = target.previousElementSibling;
                if (prev && (prev.id === 'reply-intro' || prev.classList.contains('gmail_attr') || /^\s*(Vào\s+ngày|On\s+.+wrote\s*:)/i.test(prev.textContent || ''))) {
                    hiddenGroup.unshift(prev);
                }

                hiddenGroup.forEach(function (el) {
                    el.classList.add('satek-cv-quote-hidden');
                });

                hiddenGroup[0].parentNode.insertBefore(bar, hiddenGroup[0]);

                btn.addEventListener('click', function () {
                    var expanded = btn.getAttribute('aria-expanded') === 'true';
                    var next = !expanded;
                    btn.setAttribute('aria-expanded', next ? 'true' : 'false');
                    btn.setAttribute('title', next ? getLabel('hide_quotes') : getLabel('toggle_quotes'));
                    hiddenGroup.forEach(function (el) {
                        el.classList.toggle('satek-cv-quote-hidden', !next);
                    });
                    if (typeof onResize === 'function') {
                        onResize();
                    }
                });

                // Only hide subsequent nested/extra top-level quotes automatically; keep idx >= 0 consistent
                void idx;
            });
        }

        function isAncestorInList(el, list) {
            var p = el.parentElement;
            while (p) {
                if (list.indexOf(p) !== -1) {
                    return true;
                }
                p = p.parentElement;
            }
            return false;
        }

        function render() {
            openIframes = [];
            var total = state.messages.length;
            var totalBadgeCount = data.total_count || total;
            var anyCollapsed = state.messages.some(function (m) { return !m.is_expanded; });

            var headerHtml = '<div class="satek-cv-header">'
                + '<div class="satek-cv-title-row">'
                + '<h2 class="satek-cv-subject">' + escapeHtml(data.subject || '') + '</h2>'
                + (totalBadgeCount > 1
                    ? '<span class="satek-cv-total-pill">' + escapeHtml(getLabel('messages_count', { nr: totalBadgeCount })) + '</span>'
                    : '')
                + '</div>'
                + '<div class="satek-cv-header-tools">'
                + (total > 1
                    ? '<button type="button" class="satek-cv-tool-btn" data-action="toggle-all">'
                        + escapeHtml(anyCollapsed ? getLabel('expand_all') : getLabel('collapse_all'))
                        + '</button>'
                    : '')
                + '</div></div>';

            // Compute Gmail-style super-collapse for consecutive middle collapsed messages
            var items = buildDisplaySequence();
            var cardsHtml = items.map(function (item) {
                if (item.kind === 'older-bar') {
                    return '<button type="button" class="satek-cv-older-bar" data-action="show-older">'
                        + '<span class="satek-cv-older-count">' + escapeHtml(item.count) + '</span>'
                        + '<span>' + escapeHtml(getLabel('older_messages', { nr: item.count })) + '</span>'
                        + '</button>';
                }
                return renderCardShell(item.msg, item.index === total - 1);
            }).join('');

            var lastMsg = state.messages[total - 1];
            var bottomHtml = '';
            if (lastMsg && !state.inlineComposer) {
                if (lastMsg.flags && lastMsg.flags.draft) {
                    bottomHtml = '<div class="satek-cv-bottom-actions">'
                        + '<button type="button" class="satek-cv-action-pill is-primary" data-action="edit-draft" data-id="' + escapeHtml(lastMsg.id) + '">' + escapeHtml(getLabel('edit_draft')) + '</button>'
                        + '</div>';
                } else {
                    bottomHtml = '<div class="satek-cv-bottom-actions">'
                        + '<button type="button" class="satek-cv-action-pill" data-action="reply" data-id="' + escapeHtml(lastMsg.id) + '"><span class="ico ico-reply"></span>' + escapeHtml(getLabel('reply')) + '</button>'
                        + '<button type="button" class="satek-cv-action-pill" data-action="reply-all" data-id="' + escapeHtml(lastMsg.id) + '"><span class="ico ico-replyall"></span>' + escapeHtml(getLabel('reply_all')) + '</button>'
                        + '<button type="button" class="satek-cv-action-pill" data-action="forward" data-id="' + escapeHtml(lastMsg.id) + '"><span class="ico ico-forward"></span>' + escapeHtml(getLabel('forward')) + '</button>'
                        + '</div>';
                }
            }

            messagesWrap.innerHTML = '<div class="satek-cv-sheet">' + headerHtml + '<div class="satek-cv-list">' + cardsHtml + '</div>' + bottomHtml + '</div>';

            if (state.extwinBtn) {
                var tools = messagesWrap.querySelector('.satek-cv-header-tools');
                if (tools && !tools.querySelector('a.extwin')) {
                    tools.appendChild(state.extwinBtn);
                }
            }

            // Populate expanded message iframes
            state.messages.forEach(function (m) {
                if (!m.is_expanded) {
                    return;
                }
                var bodyData = state.bodies[m.id];
                if (bodyData) {
                    var slot = messagesWrap.querySelector('.satek-cv-card[data-id="' + cssEsc(m.id) + '"] .satek-cv-body-slot');
                    if (slot) {
                        mountBodyIframe(slot, m, bodyData);
                    }
                } else if (!state.loading[m.id] && !state.errors[m.id]) {
                    fetchMessageBody(m.id, false);
                }
            });
        }

        function showToast(text, isError) {
            if (toastTimer) {
                clearTimeout(toastTimer);
                toastTimer = null;
            }
            if (!text) {
                toastSlot.innerHTML = '';
                return;
            }
            toastSlot.innerHTML = '<div class="satek-cv-toast' + (isError ? ' is-error' : '') + '">' + escapeHtml(text) + '</div>';
            toastTimer = setTimeout(function () {
                toastSlot.innerHTML = '';
            }, 3400);
        }

        function cssEsc(v) {
            if (window.CSS && typeof window.CSS.escape === 'function') {
                return window.CSS.escape(v);
            }
            return String(v).replace(/["\\]/g, '\\$&');
        }

        function buildDisplaySequence() {
            var msgs = state.messages;
            var out = [];
            if (state.showAllOlder || msgs.length <= 5) {
                if (data.truncated_older > 0) {
                    out.push({ kind: 'older-bar', count: data.truncated_older });
                }
                for (var i = 0; i < msgs.length; i++) {
                    out.push({ kind: 'msg', msg: msgs[i], index: i });
                }
                return out;
            }

            var run = [];
            function flushRun() {
                if (run.length >= 3) {
                    out.push({ kind: 'older-bar', count: run.length + (data.truncated_older || 0) });
                } else {
                    for (var r = 0; r < run.length; r++) {
                        out.push(run[r]);
                    }
                }
                run = [];
            }

            for (var idx = 0; idx < msgs.length; idx++) {
                var m = msgs[idx];
                var canGroup = (idx > 0 && idx < msgs.length - 1 && !m.is_expanded);
                if (canGroup) {
                    run.push({ kind: 'msg', msg: m, index: idx });
                } else {
                    flushRun();
                    out.push({ kind: 'msg', msg: m, index: idx });
                }
            }
            flushRun();
            return out;
        }

        function renderCardShell(msg, isLast) {
            var isExpanded = !!msg.is_expanded;
            var isUnread = !msg.flags.seen;
            var isStarred = !!msg.flags.flagged;
            var isDraft = !!(msg.flags && msg.flags.draft);
            var isSelf = Boolean(msg.from && msg.from.is_self);
            var bodyData = state.bodies[msg.id];
            var isLoading = !!state.loading[msg.id];
            var errText = state.errors[msg.id];
            var detailsShown = !!state.detailsOpen[msg.id];
            var menuOpen = (state.activeMenuId === msg.id);

            var cardCls = 'satek-cv-card'
                + (isExpanded ? ' is-expanded' : ' is-collapsed')
                + (isSelf ? ' is-self' : ' is-other')
                + (isUnread ? ' is-unread' : '')
                + (isDraft ? ' is-draft' : '')
                + (isLast ? ' is-latest' : '');

            var starBtn = '<button type="button" class="satek-cv-icon-btn satek-cv-star' + (isStarred ? ' is-starred' : '') + '" data-action="star" data-id="' + escapeHtml(msg.id) + '" title="' + escapeHtml(getLabel(isStarred ? 'unstar' : 'star')) + '" aria-label="' + escapeHtml(getLabel(isStarred ? 'unstar' : 'star')) + '"></button>';

            if (!isExpanded) {
                return '<article class="' + cardCls + '" data-id="' + escapeHtml(msg.id) + '" data-mbox="' + escapeHtml(msg.mbox) + '" data-uid="' + escapeHtml(msg.uid) + '">'
                    + '<div class="satek-cv-collapsed-row" data-action="toggle-card" data-id="' + escapeHtml(msg.id) + '" role="button" tabindex="0">'
                    + renderAvatarHtml(msg)
                    + '<div class="satek-cv-collapsed-main">'
                    + '<div class="satek-cv-collapsed-top">'
                    + '<span class="satek-cv-sender">' + escapeHtml(msg.from.name) + '</span>'
                    + renderBadgeHtml(msg.folder_labels)
                    + '<span class="satek-cv-meta-right">'
                    + (msg.has_attachments ? '<span class="satek-cv-clip" aria-hidden="true"></span>' : '')
                    + '<span class="satek-cv-date">' + escapeHtml(msg.date_short) + '</span>'
                    + '</span>'
                    + '</div>'
                    + '<div class="satek-cv-snippet">' + escapeHtml(msg.snippet || ' ') + '</div>'
                    + '</div>'
                    + starBtn
                    + '</div></article>';
            }

            var senderEmail = msg.from.email && msg.from.name !== msg.from.email
                ? '<span class="satek-cv-email">&lt;' + escapeHtml(msg.from.email) + '&gt;</span>'
                : '';

            var subSummary = formatRecipientCompact(msg);
            var menuHtml = menuOpen
                ? '<div class="satek-cv-more-menu" role="menu">'
                + (isDraft
                    ? '<button type="button" data-action="edit-draft" data-id="' + escapeHtml(msg.id) + '">' + escapeHtml(getLabel('edit_draft')) + '</button>'
                    : '<button type="button" data-action="reply" data-id="' + escapeHtml(msg.id) + '">' + escapeHtml(getLabel('reply')) + '</button>'
                    + '<button type="button" data-action="reply-all" data-id="' + escapeHtml(msg.id) + '">' + escapeHtml(getLabel('reply_all')) + '</button>'
                    + '<button type="button" data-action="forward" data-id="' + escapeHtml(msg.id) + '">' + escapeHtml(getLabel('forward')) + '</button>')
                + '<button type="button" data-action="mark-unread" data-id="' + escapeHtml(msg.id) + '">' + escapeHtml(getLabel('mark_unread')) + '</button>'
                + '<button type="button" data-action="open-standalone" data-id="' + escapeHtml(msg.id) + '">' + escapeHtml(getLabel('open_standalone')) + '</button>'
                + '<button type="button" class="is-danger" data-action="delete" data-id="' + escapeHtml(msg.id) + '">' + escapeHtml(getLabel('delete_msg')) + '</button>'
                + '</div>'
                : '';

            var headerActions = '<div class="satek-cv-card-actions">'
                + '<span class="satek-cv-date" title="' + escapeHtml(msg.date_full) + '">' + escapeHtml(msg.date_short) + '</span>'
                + starBtn
                + (isDraft
                    ? '<button type="button" class="satek-cv-edit-chip" data-action="edit-draft" data-id="' + escapeHtml(msg.id) + '">' + escapeHtml(getLabel('edit_draft')) + '</button>'
                    : '<button type="button" class="satek-cv-icon-btn satek-cv-reply-btn" data-action="reply" data-id="' + escapeHtml(msg.id) + '" title="' + escapeHtml(getLabel('reply')) + '"></button>')
                + '<div class="satek-cv-more-wrap">'
                + '<button type="button" class="satek-cv-icon-btn satek-cv-more-btn" data-action="toggle-menu" data-id="' + escapeHtml(msg.id) + '" title="' + escapeHtml(getLabel('more_actions')) + '" aria-expanded="' + (menuOpen ? 'true' : 'false') + '"></button>'
                + menuHtml
                + '</div></div>';

            var notices = '';
            if (isDraft) {
                notices += '<div class="satek-cv-notice is-draft">'
                    + '<span>' + escapeHtml(getLabel('draft_badge')) + '</span>'
                    + '<button type="button" class="satek-cv-notice-btn" data-action="edit-draft" data-id="' + escapeHtml(msg.id) + '">' + escapeHtml(getLabel('edit_draft')) + '</button>'
                    + '</div>';
            }
            if (bodyData && bodyData.has_remote_objects && !bodyData.is_safe) {
                notices += '<div class="satek-cv-notice is-remote">'
                    + '<span>' + escapeHtml(getLabel('blocked_images_msg')) + '</span>'
                    + '<button type="button" class="satek-cv-notice-btn" data-action="allow-remote" data-id="' + escapeHtml(msg.id) + '">' + escapeHtml(getLabel('allow_images')) + '</button>'
                    + '</div>';
            }

            var bodyArea = '';
            if (isLoading && !bodyData) {
                bodyArea = '<div class="satek-cv-loading"><span class="satek-cv-spinner"></span><span>' + escapeHtml(getLabel('loading_message')) + '</span></div>';
            } else if (errText && !bodyData) {
                bodyArea = '<div class="satek-cv-error"><span>' + escapeHtml(getLabel('load_error')) + '</span><button type="button" class="satek-cv-notice-btn" data-action="retry-load" data-id="' + escapeHtml(msg.id) + '">' + escapeHtml(getLabel('retry')) + '</button></div>';
            } else {
                bodyArea = '<div class="satek-cv-body-slot"></div>';
            }

            return '<article class="' + cardCls + '" data-id="' + escapeHtml(msg.id) + '" data-mbox="' + escapeHtml(msg.mbox) + '" data-uid="' + escapeHtml(msg.uid) + '">'
                + '<header class="satek-cv-expanded-head">'
                + renderAvatarHtml(msg)
                + '<div class="satek-cv-head-info" data-action="toggle-card" data-id="' + escapeHtml(msg.id) + '">'
                + '<div class="satek-cv-head-top">'
                + '<span class="satek-cv-sender">' + escapeHtml(msg.from.name) + '</span>'
                + senderEmail
                + renderBadgeHtml(msg.folder_labels)
                + '</div>'
                + '<div class="satek-cv-head-sub">'
                + '<span class="satek-cv-sub-to">' + escapeHtml(subSummary) + '</span>'
                + '<button type="button" class="satek-cv-details-toggle' + (detailsShown ? ' is-open' : '') + '" data-action="toggle-details" data-id="' + escapeHtml(msg.id) + '" title="' + escapeHtml(getLabel(detailsShown ? 'hide_details' : 'show_details')) + '" aria-expanded="' + (detailsShown ? 'true' : 'false') + '"></button>'
                + '</div>'
                + '</div>'
                + headerActions
                + '</header>'
                + (detailsShown ? renderDetailsTable(msg, bodyData) : '')
                + notices
                + '<div class="satek-cv-card-body">' + bodyArea + renderAttachmentsHtml(bodyData) + '</div>'
                + '</article>';
        }

        function findMsg(id) {
            for (var i = 0; i < state.messages.length; i++) {
                if (state.messages[i].id === id) {
                    return state.messages[i];
                }
            }
            return null;
        }

        function fetchMessageBody(id, safe) {
            var msg = findMsg(id);
            if (!msg) {
                return;
            }
            if (state.loading[id]) {
                return;
            }
            state.loading[id] = true;
            state.errors[id] = null;
            render();

            var sep = data.endpoints.load_message.indexOf('?') === -1 ? '?' : '&';
            var url = data.endpoints.load_message
                + sep + '_mbox=' + encodeURIComponent(msg.mbox)
                + '&_uid=' + encodeURIComponent(msg.uid)
                + (safe ? '&_safe=1' : '');

            fetch(url, { credentials: 'same-origin' })
                .then(function (resp) {
                    if (!resp.ok) {
                        throw new Error('HTTP ' + resp.status);
                    }
                    return resp.json();
                })
                .then(function (json) {
                    state.loading[id] = false;
                    if (!json || !json.ok) {
                        state.errors[id] = 'load_failed';
                    } else {
                        state.bodies[id] = json;
                        msg.body_loaded = true;
                    }
                    render();
                })
                .catch(function () {
                    state.loading[id] = false;
                    state.errors[id] = 'load_failed';
                    render();
                });
        }

        function activeRequestToken() {
            var prc = getParentRc();
            if (prc && prc.env && prc.env.request_token) {
                return prc.env.request_token;
            }
            if (window.rcmail && window.rcmail.env && window.rcmail.env.request_token) {
                return window.rcmail.env.request_token;
            }
            return data.token || '';
        }

        function postRoundcubeAction(url, params) {
            var token = activeRequestToken();
            var form = new URLSearchParams();
            form.append('_token', token);
            form.append('_remote', '1');
            form.append('_quiet', '1');
            form.append('_from', 'show');
            Object.keys(params).forEach(function (k) {
                form.append(k, params[k]);
            });
            return fetch(url, {
                method: 'POST',
                credentials: 'same-origin',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
                    'X-Roundcube-Request': token
                },
                body: form.toString()
            });
        }

        function syncParentRowFlag(msg, prop, val) {
            var prc = getParentRc();
            if (!prc || !prc.env || prc.env.mailbox !== msg.mbox) {
                return;
            }
            try {
                if (typeof prc.set_message === 'function') {
                    prc.set_message(msg.uid, prop, val);
                }
            } catch (e) { /* ignore */ }
        }

        function markMessageRead(msg, read) {
            msg.flags.seen = read;
            syncParentRowFlag(msg, 'unread', !read);
            postRoundcubeAction(data.endpoints.mark, {
                _uid: msg.uid,
                _mbox: msg.mbox,
                _flag: read ? 'read' : 'unread'
            }).then(function () {
                var prc = getParentRc();
                if (prc && typeof prc.refresh === 'function' && prc.env && prc.env.mailbox === msg.mbox) {
                    // Keep unread badge accurate
                    prc.http_get('check-recent', { _mbox: msg.mbox });
                }
            }).catch(function () { /* ignore */ });
        }

        function toggleStar(msg) {
            var next = !msg.flags.flagged;
            msg.flags.flagged = next;
            syncParentRowFlag(msg, 'flagged', next);
            render();
            postRoundcubeAction(data.endpoints.mark, {
                _uid: msg.uid,
                _mbox: msg.mbox,
                _flag: next ? 'flagged' : 'unflagged'
            });
        }

        function deleteCardMessage(msg) {
            if (!window.confirm(getLabel('confirm_delete'))) {
                return;
            }
            var prc = getParentRc();
            var trash = prc && prc.env ? prc.env.trash_mailbox : '';
            var useTrashMove = !!(trash && msg.mbox !== trash && !(prc && prc.env && prc.env.flag_for_deletion));

            var endpoint = data.endpoints.delete;
            var payload = { _uid: msg.uid, _mbox: msg.mbox };

            if (useTrashMove) {
                endpoint = data.endpoints.move || data.endpoints.mark.replace(/_action=mark/, '_action=move');
                payload._target_mbox = trash;
            }

            postRoundcubeAction(endpoint, payload).then(function (resp) {
                if (!resp.ok) {
                    return;
                }
                state.messages = state.messages.filter(function (m) { return m.id !== msg.id; });
                if (!state.messages.length) {
                    if (prc && typeof prc.command === 'function') {
                        prc.show_contentframe(false);
                        prc.list_mailbox();
                    }
                    return;
                }
                if (prc && prc.env && prc.env.mailbox === msg.mbox && prc.message_list) {
                    try {
                        prc.message_list.remove_row(msg.uid, false);
                    } catch (e) { /* ignore */ }
                }
                state.messages[state.messages.length - 1].is_expanded = true;
                render();
            });
        }

        function stripHtmlTags(html) {
            var tmp = document.createElement('div');
            tmp.innerHTML = String(html || '');
            return (tmp.textContent || tmp.innerText || '').trim();
        }

        function getInlineEditor() {
            if (window.tinymce && typeof window.tinymce.get === 'function') {
                return window.tinymce.get('satek-comp-body') || null;
            }
            return null;
        }

        function syncInlineEditorDarkMode(ed) {
            try {
                var edDoc = ed && typeof ed.getDoc === 'function' ? ed.getDoc() : null;
                if (edDoc && edDoc.documentElement) {
                    var dmBg = satekDark ? '#1e1a16' : '#22282f';
                    edDoc.documentElement.classList.toggle('dark-mode', dark);
                    edDoc.documentElement.style.colorScheme = dark ? 'dark' : 'light';
                    edDoc.documentElement.style.backgroundColor = dark ? dmBg : '#ffffff';
                    if (edDoc.body) {
                        edDoc.body.style.backgroundColor = dark ? dmBg : '#ffffff';
                        edDoc.body.style.color = dark ? '#e5ebf0' : '#1f2933';
                    }
                }
            } catch (err) { /* ignore */ }
        }

        function syncInlineEditorToState(c) {
            if (!c) {
                return;
            }
            var ed = getInlineEditor();
            if (ed) {
                try {
                    c.bodyHtml = ed.getContent();
                    c.body = ed.getContent({ format: 'text' });
                } catch (err) { /* ignore */ }
            }
            updateComposerDirty(c);
        }

        function destroyInlineEditor() {
            var ed = getInlineEditor();
            if (ed) {
                syncInlineEditorToState(state.inlineComposer);
                try {
                    ed.remove();
                } catch (err) {
                    try {
                        window.tinymce.remove('#satek-comp-body');
                    } catch (e2) { /* ignore */ }
                }
            }
        }

        function updateComposerDirty(c) {
            if (!c) {
                return;
            }
            var plain = c.body ? c.body.trim() : '';
            var htmlNonEmpty = c.bodyHtml && (stripHtmlTags(c.bodyHtml) !== '' || /<(img|table|hr)\b/i.test(c.bodyHtml));
            c.dirty = Boolean(
                plain !== ''
                || htmlNonEmpty
                || (c.attachments && c.attachments.length > 0 && c.hasUserUploadedFiles)
                || (c.mode === 'forward' && c.to && c.to.trim() !== '')
            );
        }

        function autoSizeTextarea(el) {
            if (!el) {
                return;
            }
            if (window.CSS && typeof window.CSS.supports === 'function' && window.CSS.supports('field-sizing', 'content')) {
                return;
            }
            el.style.height = 'auto';
            el.style.height = Math.max(96, Math.min(el.scrollHeight, 320)) + 'px';
        }

        function openInlineComposer(msg, mode) {
            if (!data.endpoints.reply_init) {
                openComposeForMsg(msg, mode);
                return;
            }
            var cur = state.inlineComposer;
            if (cur && cur.dirty && cur.refMsgId !== msg.id) {
                if (!window.confirm(getLabel('switch_composer_confirm'))) {
                    return;
                }
            }
            if (cur && cur.composeId && cur.refMsgId !== msg.id) {
                postRoundcubeAction(data.endpoints.discard_reply, { _compose_id: cur.composeId }).catch(function () {});
            }

            // Reuse initialized session instantly if switching mode on same referenced message (unless forward attachments needed)
            if (cur && !cur.initializing && cur.refMsgId === msg.id && cur.composeId && mode !== 'forward') {
                switchComposerMode(mode);
                focusComposerBody();
                return;
            }

            state.inlineComposer = {
                initializing: true,
                composeId: '',
                mode: mode,
                refMsgId: msg.id,
                refMbox: msg.mbox,
                refUid: msg.uid,
                refSender: (msg.from && msg.from.name) ? msg.from.name : '',
                identities: [],
                from: '',
                presets: {},
                to: '',
                cc: '',
                bcc: '',
                showCcBcc: (mode === 'reply-all'),
                showSubject: (mode === 'forward'),
                subject: '',
                body: '',
                bodyHtml: '',
                isHtml: Boolean(window.tinymce && window.rcmail && window.rcmail.env && window.rcmail.env.editor_config),
                showRichToolbar: true,
                includeSig: true,
                sigIdentityId: '',
                sigMenuOpen: false,
                pendingFocusTarget: null,
                quoteHtml: '',
                hasQuote: false,
                includeQuote: true,
                quotePreviewOpen: (mode === 'forward'),
                attachments: [],
                hasUserUploadedFiles: false,
                uploading: false,
                sending: false,
                error: null,
                errorField: null,
                dirty: false
            };

            // Hide bottom quick-reply pills smoothly & show composer loading box
            renderThreadOnly();
            renderComposer(true);

            postRoundcubeAction(data.endpoints.reply_init, {
                _mbox: msg.mbox,
                _uid: msg.uid,
                _mode: mode
            }).then(function (resp) {
                return resp.json().catch(function () { return null; }).then(function (json) {
                    return { ok: resp.ok, json: json };
                });
            }).then(function (result) {
                var c = state.inlineComposer;
                if (!c || c.refMsgId !== msg.id) {
                    return;
                }
                if (!result.ok || !result.json || !result.json.ok) {
                    c.initializing = false;
                    c.error = (result.json && result.json.error) || getLabel('send_failed');
                    renderComposer(false);
                    return;
                }
                var res = result.json;
                c.initializing = false;
                c.composeId = res.compose_id || '';
                c.mode = res.mode || mode;
                c.refSender = res.ref_sender || c.refSender;
                c.identities = Array.isArray(res.identities) ? res.identities : [];
                c.from = res.selected_identity_id || (c.identities[0] ? c.identities[0].id : '');
                c.sigIdentityId = c.from;
                c.includeSig = Boolean(resolveComposerSignatureHtml(c));
                c.isHtml = Boolean(window.tinymce && window.rcmail && window.rcmail.env && window.rcmail.env.editor_config);
                c.presets = res.presets || {};
                c.to = res.to || '';
                c.cc = res.cc || '';
                c.bcc = '';
                c.showCcBcc = Boolean(c.cc);
                c.showSubject = (c.mode === 'forward');
                c.subject = res.subject || '';
                c.quoteHtml = res.quote_html || '';
                c.hasQuote = Boolean(res.has_quote);
                c.includeQuote = true;
                c.quotePreviewOpen = (c.mode === 'forward');
                c.attachments = Array.isArray(res.attachments) ? res.attachments : [];
                c.error = null;
                renderComposer(true);
                focusComposerTarget(c.mode === 'forward' ? 'to' : 'body');
            }).catch(function () {
                var c = state.inlineComposer;
                if (c) {
                    c.initializing = false;
                    c.error = getLabel('send_failed');
                    renderComposer(false);
                }
            });
        }

        function renderThreadOnly() {
            render();
        }

        function focusComposerTarget(target) {
            if (state.inlineComposer) {
                state.inlineComposer.pendingFocusTarget = target;
            }
            setTimeout(function () {
                if (target === 'body') {
                    var ed = getInlineEditor();
                    if (ed && ed.initialized) {
                        if (state.inlineComposer) {
                            state.inlineComposer.pendingFocusTarget = null;
                        }
                        try { ed.focus(); } catch (err) { /* ignore */ }
                        return;
                    }
                }
                var sel = target === 'to' ? '.satek-cv-comp-to' : (target === 'cc' ? '.satek-cv-comp-cc' : '.satek-cv-comp-textarea');
                var el = composerSlot.querySelector(sel);
                if (el) {
                    el.focus();
                }
            }, 35);
        }

        function focusComposerBody() {
            focusComposerTarget('body');
        }

        function switchComposerMode(newMode) {
            var c = state.inlineComposer;
            if (!c || c.mode === newMode) {
                return;
            }
            if (newMode === 'forward' && !c.attachments.length) {
                var preservedBody = c.body;
                var msgObj = findMsg(c.refMsgId);
                if (msgObj && msgObj.has_attachments) {
                    openInlineComposer(msgObj, 'forward');
                    setTimeout(function () {
                        if (state.inlineComposer && preservedBody) {
                            state.inlineComposer.body = preservedBody;
                            updateComposerDirty(state.inlineComposer);
                            var ta = composerSlot.querySelector('.satek-cv-comp-textarea');
                            if (ta) {
                                ta.value = preservedBody;
                                autoSizeTextarea(ta);
                            }
                        }
                    }, 300);
                    return;
                }
            }
            c.mode = newMode;
            var preset = (c.presets && c.presets[newMode]) ? c.presets[newMode] : null;
            if (preset) {
                c.to = preset.to || '';
                c.cc = preset.cc || '';
                c.subject = preset.subject || c.subject;
            }
            c.showCcBcc = Boolean(c.cc);
            c.showSubject = (newMode === 'forward');
            c.quotePreviewOpen = (newMode === 'forward');
            c.error = null;
            c.errorField = null;
            updateComposerDirty(c);
            renderComposer(false);
            focusComposerTarget(newMode === 'forward' ? 'to' : 'body');
        }

        function getSelectedIdentity(c) {
            if (!c || !c.identities || !c.identities.length) {
                return null;
            }
            for (var i = 0; i < c.identities.length; i++) {
                if (String(c.identities[i].id) === String(c.from)) {
                    return c.identities[i];
                }
            }
            return c.identities[0];
        }

        function findIdentityById(c, iid) {
            if (!c || !c.identities || !iid) {
                return null;
            }
            for (var i = 0; i < c.identities.length; i++) {
                if (String(c.identities[i].id) === String(iid)) {
                    return c.identities[i];
                }
            }
            return null;
        }

        function resolveComposerSignatureHtml(c) {
            if (!c || !c.includeSig) {
                return '';
            }
            var targetId = c.sigIdentityId || c.from;
            var picked = findIdentityById(c, targetId) || getSelectedIdentity(c);
            if (!picked) {
                return '';
            }
            if (c.sigIdentityId && String(c.sigIdentityId) !== String(c.from)) {
                return picked.manual_signature_html || picked.signature_html || '';
            }
            if (c.sigManualChosen) {
                return picked.manual_signature_html || picked.signature_html || '';
            }
            return picked.signature_html || '';
        }

        function buildSigMenuInnerHtml(c) {
            var activeId = String(c.sigIdentityId || c.from || '');
            var itemsHtml = '';
            (c.identities || []).forEach(function (it) {
                var sigContent = it.manual_signature_html || it.signature_html || '';
                if (!sigContent) {
                    return;
                }
                var isSelected = c.includeSig && String(it.id) === activeId;
                itemsHtml += '<button type="button" class="satek-cv-sig-item' + (isSelected ? ' is-selected' : '') + '" data-sig-action="pick" data-sig-id="' + escapeHtml(it.id) + '">'
                    + '<span class="satek-cv-sig-check">' + (isSelected ? '✓' : '') + '</span>'
                    + '<span class="satek-cv-sig-label">' + escapeHtml(it.label || it.email || it.id) + '</span>'
                    + '</button>';
            });
            itemsHtml += '<button type="button" class="satek-cv-sig-item is-none' + (!c.includeSig ? ' is-selected' : '') + '" data-sig-action="none">'
                + '<span class="satek-cv-sig-check">' + (!c.includeSig ? '✓' : '') + '</span>'
                + '<span class="satek-cv-sig-label">' + escapeHtml(getLabel('no_sig_option') || 'No signature') + '</span>'
                + '</button>';

            var manageHtml = '';
            if (data.sig_modal_url && data.sig_quick_enabled) {
                manageHtml = '<div class="satek-cv-sig-sep"></div>'
                    + '<button type="button" class="satek-cv-sig-item is-manage" data-sig-action="manage">'
                    + '<span class="satek-cv-sig-manage-ico" aria-hidden="true"></span>'
                    + '<span class="satek-cv-sig-label">' + escapeHtml(getLabel('manage_sig') || 'Configure & edit signature') + '</span>'
                    + '</button>';
            }

            return '<div class="satek-cv-sig-head">' + escapeHtml(getLabel('insertsig_section') || 'Insert signature') + '</div>'
                + itemsHtml
                + manageHtml;
        }

        function refreshSignatureUiInPlace(c) {
            if (!c) {
                return;
            }
            var sigSlot = composerSlot.querySelector('.satek-cv-comp-sig-slot');
            if (sigSlot) {
                var sHtml = resolveComposerSignatureHtml(c);
                sigSlot.innerHTML = sHtml
                    ? '<div class="satek-cv-comp-sig"><div class="satek-cv-comp-sig-body">' + sHtml + '</div><button type="button" class="satek-cv-comp-sig-rm" data-sig-action="none" title="' + escapeHtml(getLabel('no_sig_option') || 'No signature') + '" aria-label="' + escapeHtml(getLabel('no_sig_option') || 'No signature') + '">&times;</button></div>'
                    : '';
            }
            var sigBtn = composerSlot.querySelector('.satek-cv-comp-sig-btn');
            if (sigBtn) {
                sigBtn.classList.toggle('is-active', Boolean(c.includeSig && resolveComposerSignatureHtml(c)));
                sigBtn.setAttribute('aria-expanded', c.sigMenuOpen ? 'true' : 'false');
            }
            var sigMenu = composerSlot.querySelector('.satek-cv-sig-menu');
            if (sigMenu) {
                sigMenu.innerHTML = buildSigMenuInnerHtml(c);
                sigMenu.hidden = !c.sigMenuOpen;
            }
        }

        function openInlineSignatureModal(c) {
            if (!data.sig_modal_url) {
                return;
            }
            var targetRc = getParentRc() || window.rcmail;
            if (!targetRc || typeof targetRc.simple_dialog !== 'function') {
                window.open(data.sig_modal_url, '_blank');
                return;
            }
            var targetWin = targetRc === window.parent ? window.parent : window;
            var prevSync = targetWin.satekSignatureSync;
            var activeDialog = null;

            targetWin.satekSignatureSync = function (sigData, insertNow) {
                if (typeof prevSync === 'function') {
                    try { prevSync(sigData, insertNow); } catch (e) { /* ignore */ }
                }
                if (!sigData) {
                    return;
                }
                var curComp = state.inlineComposer;
                var sigMap = sigData.signatures || {};
                if (curComp && Array.isArray(curComp.identities)) {
                    (sigData.identities || []).forEach(function (updated) {
                        var match = findIdentityById(curComp, updated.id);
                        var mapped = sigMap[String(updated.id)];
                        var nextHtml = mapped && mapped.html ? mapped.html : '';
                        if (match) {
                            match.signature_html = nextHtml;
                            match.manual_signature_html = nextHtml;
                            match.label = updated.label || match.label;
                        }
                    });
                    if (insertNow && sigData.iid) {
                        curComp.includeSig = true;
                        curComp.sigManualChosen = true;
                        curComp.sigIdentityId = String(sigData.iid);
                    }
                    refreshSignatureUiInPlace(curComp);
                }
                if (insertNow && activeDialog && typeof activeDialog.dialog === 'function') {
                    try { activeDialog.dialog('close'); } catch (e) { /* ignore */ }
                }
            };

            var iidParam = encodeURIComponent(c.sigIdentityId || c.from || '');
            var sep = data.sig_modal_url.indexOf('?') > -1 ? '&' : '?';
            var src = data.sig_modal_url + sep + '_compose=1' + (iidParam ? '&_iid=' + iidParam : '');
            var frameEl = document.createElement('iframe');
            frameEl.id = 'satek-sig-inline-frame';
            frameEl.className = 'iframe';
            frameEl.src = src;
            frameEl.title = getLabel('signature_btn') || 'Signature';
            frameEl.style.width = '100%';
            frameEl.style.height = '100%';
            frameEl.style.border = '0';

            activeDialog = targetRc.simple_dialog(frameEl, getLabel('manage_sig') || 'Signature settings', null, {
                cancel_button: false,
                height: 585,
                width: 580
            });
        }

        function buildTinyFontFormats(cfg) {
            var out = ['Be Vietnam Pro=be vietnam pro,system-ui,-apple-system,segoe ui,roboto,arial,sans-serif'];
            var map = (cfg && cfg.font_formats && typeof cfg.font_formats === 'object') ? cfg.font_formats : {};
            Object.keys(map).forEach(function (k) {
                if (k.toLowerCase() === 'be vietnam pro') {
                    return;
                }
                var val = String(map[k] || '').replace(/"/g, '').toLowerCase();
                if (val) {
                    out.push(k + '=' + val);
                }
            });
            return out.join('; ');
        }

        function mountInlineTinyMce(taEl, c) {
            if (!c || !c.isHtml || !taEl || !window.tinymce || typeof window.tinymce.init !== 'function') {
                return false;
            }
            var rcEnv = (window.rcmail && window.rcmail.env) ? window.rcmail.env : {};
            var cfg = rcEnv.editor_config || {};
            var assetsPath = function (p) {
                return (window.rcmail && typeof window.rcmail.assets_path === 'function') ? window.rcmail.assets_path(p) : p;
            };
            var sizes = (Array.isArray(cfg.fontsize_formats) && cfg.fontsize_formats.length)
                ? cfg.fontsize_formats.join(' ')
                : '8pt 9pt 10pt 11pt 12pt 14pt 18pt 24pt 36pt';
            var dmBg = satekDark ? '#1e1a16' : '#22282f';
            var contentStyle = (cfg.content_style || '')
                + ' html{background:#ffffff;color:#1f2933;color-scheme:light;}'
                + ' body{margin:10px 14px;background:#ffffff;color:#1f2933;font-family:"Be Vietnam Pro",system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;font-size:14px;line-height:1.6;}'
                + ' html.dark-mode,html.dark-mode body,html.dark-mode .mce-content-body{background:' + dmBg + ' !important;background-color:' + dmBg + ' !important;color:#e5ebf0 !important;color-scheme:dark !important;}'
                + ' .mce-content-body[data-mce-placeholder]:not(.mce-visualblocks)::before{color:#9aa5b1;font-style:normal;left:14px;}';

            var syncTimer = null;
            var syncEditorHeight = function (ed) {
                try {
                    var bodyEl = ed.getBody();
                    var toxContainer = ed.getContainer();
                    if (!bodyEl || !toxContainer) {
                        return;
                    }
                    var headerEl = toxContainer.querySelector('.tox-editor-header');
                    var headerH = (headerEl && headerEl.offsetParent !== null) ? headerEl.offsetHeight : 0;
                    var contentH = Math.max(115, Math.min(300, (bodyEl.scrollHeight || 115) + 18));
                    toxContainer.style.height = (headerH + contentH + 2) + 'px';
                } catch (err) { /* ignore */ }
            };

            window.tinymce.init({
                selector: '#satek-comp-body',
                theme: 'silver',
                language: cfg.lang || 'vi',
                cache_suffix: 's=5080200',
                menubar: false,
                statusbar: false,
                branding: false,
                toolbar_drawer: 'sliding',
                toolbar_mode: 'sliding',
                toolbar: 'bold italic underline strikethrough | fontselect fontsizeselect | forecolor backcolor | bullist numlist | alignleft aligncenter alignright | blockquote link unlink | removeformat undo redo',
                plugins: 'autolink directionality link lists nonbreaking paste tabfocus',
                font_formats: buildTinyFontFormats(cfg),
                fontsize_formats: sizes,
                extended_valid_elements: 'font[face|size|color|style],span[id|class|align|style]',
                valid_children: '+body[style],+blockquote[style],+div[style]',
                relative_urls: false,
                remove_script_host: false,
                convert_urls: false,
                paste_data_images: true,
                paste_webkit_styles: 'color font-size font-family font-weight background-color',
                browser_spellcheck: true,
                contextmenu: 'spellchecker',
                content_css: cfg.content_css ? assetsPath(cfg.content_css) : undefined,
                content_style: contentStyle,
                height: 170,
                setup: function (ed) {
                    ed.on('init', function () {
                        if (state.inlineComposer !== c || !document.body.contains(ed.targetElm)) {
                            try { ed.remove(); } catch (err) { /* ignore */ }
                            return;
                        }
                        syncInlineEditorDarkMode(ed);
                        if (c.bodyHtml) {
                            ed.setContent(c.bodyHtml);
                        } else if (c.body) {
                            var linesHtml = c.body.split(/\r?\n/).map(function (ln) {
                                return '<p>' + (ln ? escapeHtml(ln) : '<br>') + '</p>';
                            }).join('');
                            ed.setContent(linesHtml);
                        }
                        syncEditorHeight(ed);
                        if (c.pendingFocusTarget === 'body') {
                            c.pendingFocusTarget = null;
                            try { ed.focus(); } catch (err) { /* ignore */ }
                        }
                    });
                    ed.on('keydown', function (ev) {
                        if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
                            ev.preventDefault();
                            if (ev.isComposing || ev.keyCode === 229 || c.sending || c.uploading) {
                                return;
                            }
                            syncInlineEditorToState(c);
                            submitInlineComposer();
                        }
                    });
                    ed.on('input change keyup SetContent NodeChange', function () {
                        if (syncTimer) {
                            clearTimeout(syncTimer);
                        }
                        syncTimer = setTimeout(function () {
                            syncInlineEditorToState(c);
                            c.error = null;
                            syncEditorHeight(ed);
                        }, 40);
                    });
                }
            });
            return true;
        }

        function renderComposer(scrollIntoView) {
            destroyInlineEditor();
            composerPreviewIframe = null;
            var c = state.inlineComposer;
            if (!c) {
                composerSlot.innerHTML = '';
                return;
            }

            if (c.initializing) {
                composerSlot.innerHTML = '<div class="satek-cv-composer is-loading">'
                    + '<div class="satek-cv-loading"><span class="satek-cv-spinner"></span><span>' + escapeHtml(getLabel('inline_loading_reply')) + '</span></div>'
                    + '</div>';
                if (scrollIntoView && composerSlot.firstElementChild) {
                    composerSlot.firstElementChild.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                }
                return;
            }

            if (!c.composeId) {
                composerSlot.innerHTML = '<section class="satek-cv-composer is-loading">'
                    + '<div class="satek-cv-comp-error" role="alert">' + escapeHtml(c.error || getLabel('send_failed')) + '</div>'
                    + '<div class="satek-cv-comp-footer">'
                    + '<div class="satek-cv-comp-footer-left">'
                    + '<button type="button" class="satek-cv-comp-send" data-comp-action="retry-init">' + escapeHtml(getLabel('retry')) + '</button>'
                    + '</div>'
                    + '<button type="button" class="satek-cv-comp-tool satek-cv-comp-discard" data-comp-action="discard" title="' + escapeHtml(getLabel('discard_btn')) + '" aria-label="' + escapeHtml(getLabel('discard_btn')) + '"></button>'
                    + '</div></section>';
                composerSlot.querySelectorAll('[data-comp-action]').forEach(function (btn) {
                    btn.addEventListener('click', function () {
                        var act = btn.getAttribute('data-comp-action');
                        if (act === 'discard') {
                            discardInlineComposer();
                        } else if (act === 'retry-init') {
                            var targetMsg = findMsg(c.refMsgId);
                            state.inlineComposer = null;
                            if (targetMsg) {
                                openInlineComposer(targetMsg, c.mode);
                            }
                        }
                    });
                });
                return;
            }

            var ident = getSelectedIdentity(c);
            var modeLabelKey = c.mode === 'reply-all'
                ? 'inline_mode_reply_all'
                : (c.mode === 'forward' ? 'inline_mode_forward' : 'inline_mode_reply');

            var fromHtml = '';
            if (c.identities.length > 1) {
                fromHtml = '<label class="satek-cv-comp-label" for="satek-comp-from">' + escapeHtml(getLabel('from_label_short')) + '</label>'
                    + '<select id="satek-comp-from" class="satek-cv-comp-select" name="_from">'
                    + c.identities.map(function (it) {
                        var sel = String(it.id) === String(c.from) ? ' selected' : '';
                        return '<option value="' + escapeHtml(it.id) + '"' + sel + '>' + escapeHtml(it.label) + '</option>';
                    }).join('')
                    + '</select>';
            } else if (ident) {
                fromHtml = '<span class="satek-cv-comp-from-static">' + escapeHtml(ident.label) + '</span>';
            }

            var ccBccRows = '';
            if (c.showCcBcc) {
                ccBccRows = '<div class="satek-cv-comp-field">'
                    + '<label class="satek-cv-comp-label" for="satek-comp-cc">' + escapeHtml(getLabel('cc_label_short')) + '</label>'
                    + '<input id="satek-comp-cc" name="_cc" type="text" class="satek-cv-comp-input satek-cv-comp-cc" value="' + escapeHtml(c.cc) + '" autocomplete="email" autocorrect="off" autocapitalize="none" spellcheck="false">'
                    + '</div>'
                    + '<div class="satek-cv-comp-field">'
                    + '<label class="satek-cv-comp-label" for="satek-comp-bcc">' + escapeHtml(getLabel('bcc_label_short')) + '</label>'
                    + '<input id="satek-comp-bcc" name="_bcc" type="text" class="satek-cv-comp-input satek-cv-comp-bcc" value="' + escapeHtml(c.bcc) + '" autocomplete="email" autocorrect="off" autocapitalize="none" spellcheck="false">'
                    + '</div>';
            }

            var subjectRow = '';
            if (c.showSubject) {
                subjectRow = '<div class="satek-cv-comp-field">'
                    + '<label class="satek-cv-comp-label" for="satek-comp-subject">' + escapeHtml(getLabel('subject_label')) + '</label>'
                    + '<input id="satek-comp-subject" name="_subject" type="text" class="satek-cv-comp-input satek-cv-comp-subject" value="' + escapeHtml(c.subject) + '">'
                    + '</div>';
            }

            var attChipsHtml = '';
            if (c.attachments && c.attachments.length) {
                attChipsHtml = '<div class="satek-cv-comp-att-list">'
                    + c.attachments.map(function (att) {
                        return '<span class="satek-cv-comp-att-chip">'
                            + '<span class="satek-cv-comp-att-name">' + escapeHtml(att.name) + '</span>'
                            + '<span class="satek-cv-comp-att-size">(' + escapeHtml(att.size) + ')</span>'
                            + '<button type="button" class="satek-cv-comp-att-rm" data-comp-action="remove-att" data-file-id="' + escapeHtml(att.id) + '" title="' + escapeHtml(getLabel('remove_attachment')) + '" aria-label="' + escapeHtml(getLabel('remove_attachment')) + '">&times;</button>'
                            + '</span>';
                    }).join('')
                    + '</div>';
            }

            var activeSigHtml = resolveComposerSignatureHtml(c);
            var sigPreview = '<div class="satek-cv-comp-sig-slot">'
                + (activeSigHtml
                    ? '<div class="satek-cv-comp-sig"><div class="satek-cv-comp-sig-body">' + activeSigHtml + '</div><button type="button" class="satek-cv-comp-sig-rm" data-sig-action="none" title="' + escapeHtml(getLabel('no_sig_option') || 'No signature') + '" aria-label="' + escapeHtml(getLabel('no_sig_option') || 'No signature') + '">&times;</button></div>'
                    : '')
                + '</div>';

            var quoteCtrlHtml = '';
            if (c.hasQuote) {
                quoteCtrlHtml = '<div class="satek-cv-comp-quote-ctrl">'
                    + '<button type="button" class="satek-cv-quote-btn" data-comp-action="toggle-quote-preview" aria-expanded="' + (c.quotePreviewOpen ? 'true' : 'false') + '" title="' + escapeHtml(getLabel(c.quotePreviewOpen ? 'hide_quotes' : 'toggle_quotes')) + '">•••</button>'
                    + '<label class="satek-cv-comp-quote-check"><input type="checkbox" name="_include_quote" class="satek-cv-comp-inc-quote"' + (c.includeQuote ? ' checked' : '') + '><span>' + escapeHtml(getLabel('include_quote_label')) + '</span></label>'
                    + '</div>'
                    + (c.quotePreviewOpen ? '<div class="satek-cv-comp-quote-slot"></div>' : '');
            }

            var errHtml = c.error
                ? '<div class="satek-cv-comp-error" role="alert" id="satek-comp-err">' + escapeHtml(c.error) + '</div>'
                : '';

            var richToggleBtnHtml = c.isHtml
                ? '<button type="button" class="satek-cv-comp-tool satek-cv-comp-rich-toggle' + (c.showRichToolbar ? ' is-active' : '') + '" data-comp-action="toggle-rich-toolbar" title="' + escapeHtml(getLabel('rich_toggle') || 'Formatting') + '" aria-label="' + escapeHtml(getLabel('rich_toggle') || 'Formatting') + '" aria-pressed="' + (c.showRichToolbar ? 'true' : 'false') + '">Aa</button>'
                : '';

            var sigBtnActive = Boolean(c.includeSig && activeSigHtml);
            var sigPickerHtml = '<div class="satek-cv-sig-wrap">'
                + '<button type="button" class="satek-cv-comp-tool satek-cv-comp-sig-btn' + (sigBtnActive ? ' is-active' : '') + '" data-comp-action="toggle-sig-menu"' + (c.sending ? ' disabled' : '') + ' title="' + escapeHtml(getLabel('signature_btn') || 'Signature') + '" aria-label="' + escapeHtml(getLabel('signature_btn') || 'Signature') + '" aria-haspopup="true" aria-expanded="' + (c.sigMenuOpen ? 'true' : 'false') + '"></button>'
                + '<div class="satek-cv-sig-menu" role="menu"' + (c.sigMenuOpen ? '' : ' hidden') + '>' + buildSigMenuInnerHtml(c) + '</div>'
                + '</div>';

            var composerCls = 'satek-cv-composer'
                + (c.isHtml ? ' has-rich-editor' : '')
                + (!c.showRichToolbar ? ' is-toolbar-hidden' : '');

            composerSlot.innerHTML = '<section class="' + composerCls + '" aria-label="' + escapeHtml(getLabel(modeLabelKey)) + '">'
                + '<form class="satek-cv-comp-form" novalidate>'
                + '<div class="satek-cv-comp-topbar">'
                + '<div class="satek-cv-comp-modes">'
                + '<select class="satek-cv-comp-mode-sel" aria-label="' + escapeHtml(getLabel(modeLabelKey)) + '">'
                + '<option value="reply"' + (c.mode === 'reply' ? ' selected' : '') + '>' + escapeHtml(getLabel('inline_mode_reply')) + '</option>'
                + '<option value="reply-all"' + (c.mode === 'reply-all' ? ' selected' : '') + '>' + escapeHtml(getLabel('inline_mode_reply_all')) + '</option>'
                + '<option value="forward"' + (c.mode === 'forward' ? ' selected' : '') + '>' + escapeHtml(getLabel('inline_mode_forward')) + '</option>'
                + '</select>'
                + (c.refSender && c.mode !== 'forward' ? '<span class="satek-cv-comp-ref">' + escapeHtml(c.refSender) + '</span>' : '')
                + '</div>'
                + '<div class="satek-cv-comp-toptools">'
                + (!c.showCcBcc ? '<button type="button" class="satek-cv-comp-ghost-btn" data-comp-action="show-cc-bcc">' + escapeHtml(getLabel('show_cc_bcc')) + '</button>' : '')
                + (!c.showSubject ? '<button type="button" class="satek-cv-comp-ghost-btn" data-comp-action="show-subject">' + escapeHtml(getLabel('subject_label')) + '</button>' : '')
                + '<button type="button" class="satek-cv-comp-popout" data-comp-action="popout" title="' + escapeHtml(getLabel('popout_compose')) + '" aria-label="' + escapeHtml(getLabel('popout_compose')) + '"></button>'
                + '</div>'
                + '</div>'
                + '<div class="satek-cv-comp-fields">'
                + (fromHtml ? '<div class="satek-cv-comp-field is-from">' + fromHtml + '</div>' : '')
                + '<div class="satek-cv-comp-field">'
                + '<label class="satek-cv-comp-label" for="satek-comp-to">' + escapeHtml(getLabel('to_label_short')) + '</label>'
                + '<input id="satek-comp-to" name="_to" type="text" class="satek-cv-comp-input satek-cv-comp-to" value="' + escapeHtml(c.to) + '" autocomplete="email" autocorrect="off" autocapitalize="none" spellcheck="false"' + (c.errorField === 'to' ? ' aria-invalid="true"' : '') + (c.error ? ' aria-describedby="satek-comp-err"' : '') + '>'
                + '</div>'
                + ccBccRows
                + subjectRow
                + '</div>'
                + '<div class="satek-cv-comp-editor">'
                + '<label class="satek-cv-comp-sr-only" for="satek-comp-body">' + escapeHtml(getLabel(modeLabelKey)) + '</label>'
                + '<textarea id="satek-comp-body" name="_body" class="satek-cv-comp-textarea" placeholder="' + escapeHtml(getLabel('inline_reply_placeholder')) + '" rows="4"></textarea>'
                + sigPreview
                + quoteCtrlHtml
                + '</div>'
                + attChipsHtml
                + errHtml
                + '<div class="satek-cv-comp-footer">'
                + '<div class="satek-cv-comp-footer-left">'
                + '<button type="submit" class="satek-cv-comp-send"' + (c.sending || c.uploading ? ' disabled' : '') + '>'
                + escapeHtml(c.sending ? getLabel('sending_btn') : getLabel('send_btn'))
                + '</button>'
                + '<input type="file" class="satek-cv-comp-file-input" multiple hidden>'
                + richToggleBtnHtml
                + '<button type="button" class="satek-cv-comp-tool satek-cv-comp-attach" data-comp-action="pick-file"' + (c.sending ? ' disabled' : '') + ' title="' + escapeHtml(getLabel('attach_btn')) + '" aria-label="' + escapeHtml(getLabel('attach_btn')) + '"></button>'
                + sigPickerHtml
                + (c.uploading ? '<span class="satek-cv-comp-uploading"><span class="satek-cv-spinner"></span></span>' : '')
                + '</div>'
                + '<button type="button" class="satek-cv-comp-tool satek-cv-comp-discard" data-comp-action="discard"' + (c.sending ? ' disabled' : '') + ' title="' + escapeHtml(getLabel('discard_btn')) + '" aria-label="' + escapeHtml(getLabel('discard_btn')) + '"></button>'
                + '</div>'
                + '</form></section>';

            var formEl = composerSlot.querySelector('.satek-cv-comp-form');
            var taEl = composerSlot.querySelector('.satek-cv-comp-textarea');
            var toEl = composerSlot.querySelector('.satek-cv-comp-to');
            var ccEl = composerSlot.querySelector('.satek-cv-comp-cc');
            var bccEl = composerSlot.querySelector('.satek-cv-comp-bcc');
            var subjEl = composerSlot.querySelector('.satek-cv-comp-subject');
            var fromEl = composerSlot.querySelector('#satek-comp-from');
            var modeSel = composerSlot.querySelector('.satek-cv-comp-mode-sel');
            var fileInput = composerSlot.querySelector('.satek-cv-comp-file-input');
            var incQuoteEl = composerSlot.querySelector('.satek-cv-comp-inc-quote');

            var mountedRich = mountInlineTinyMce(taEl, c);
            if (taEl && !mountedRich) {
                c.isHtml = false;
                taEl.value = c.body || '';
                autoSizeTextarea(taEl);
                taEl.addEventListener('input', function () {
                    c.body = taEl.value;
                    c.error = null;
                    updateComposerDirty(c);
                    autoSizeTextarea(taEl);
                });
                taEl.addEventListener('keydown', function (ev) {
                    if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
                        ev.preventDefault();
                        if (ev.isComposing || ev.keyCode === 229 || c.sending || c.uploading) {
                            return;
                        }
                        if (formEl && typeof formEl.requestSubmit === 'function') {
                            formEl.requestSubmit();
                        } else {
                            submitInlineComposer();
                        }
                    }
                });
            }

            [
                { el: toEl, key: 'to' },
                { el: ccEl, key: 'cc' },
                { el: bccEl, key: 'bcc' },
                { el: subjEl, key: 'subject' }
            ].forEach(function (pair) {
                if (!pair.el) {
                    return;
                }
                pair.el.addEventListener('input', function () {
                    c[pair.key] = pair.el.value;
                    if (pair.key === 'to' && c.errorField === 'to') {
                        c.errorField = null;
                        pair.el.removeAttribute('aria-invalid');
                    }
                    c.error = null;
                    updateComposerDirty(c);
                });
                // Prevent accidental IME confirmation Enter inside single-line recipient inputs from submitting the form
                pair.el.addEventListener('keydown', function (ev) {
                    if (ev.key === 'Enter') {
                        ev.preventDefault();
                    }
                });
            });

            if (fromEl) {
                fromEl.addEventListener('change', function () {
                    c.from = fromEl.value;
                    if (!c.sigManualChosen) {
                        c.sigIdentityId = c.from;
                        c.includeSig = Boolean(resolveComposerSignatureHtml(c));
                    }
                    renderComposer(false);
                });
            }

            if (modeSel) {
                modeSel.addEventListener('change', function () {
                    switchComposerMode(modeSel.value);
                });
            }

            if (incQuoteEl) {
                incQuoteEl.addEventListener('change', function () {
                    c.includeQuote = incQuoteEl.checked;
                });
            }

            if (fileInput) {
                fileInput.addEventListener('change', function () {
                    if (fileInput.files && fileInput.files.length) {
                        uploadInlineFiles(fileInput.files);
                        fileInput.value = '';
                    }
                });
            }

            if (formEl) {
                formEl.addEventListener('submit', function (ev) {
                    ev.preventDefault();
                    submitInlineComposer();
                });
            }

            composerSlot.querySelectorAll('[data-comp-action]').forEach(function (btn) {
                btn.addEventListener('click', function () {
                    var cAct = btn.getAttribute('data-comp-action');
                    if (cAct === 'show-cc-bcc') {
                        c.showCcBcc = true;
                        renderComposer(false);
                        focusComposerTarget('cc');
                    } else if (cAct === 'show-subject') {
                        c.showSubject = true;
                        renderComposer(false);
                    } else if (cAct === 'toggle-quote-preview') {
                        c.quotePreviewOpen = !c.quotePreviewOpen;
                        renderComposer(false);
                    } else if (cAct === 'toggle-rich-toolbar') {
                        c.showRichToolbar = !c.showRichToolbar;
                        var compSection = composerSlot.querySelector('.satek-cv-composer');
                        if (compSection) {
                            compSection.classList.toggle('is-toolbar-hidden', !c.showRichToolbar);
                        }
                        btn.classList.toggle('is-active', c.showRichToolbar);
                        btn.setAttribute('aria-pressed', c.showRichToolbar ? 'true' : 'false');
                    } else if (cAct === 'toggle-sig-menu') {
                        c.sigMenuOpen = !c.sigMenuOpen;
                        refreshSignatureUiInPlace(c);
                    } else if (cAct === 'pick-file' && fileInput) {
                        fileInput.click();
                    } else if (cAct === 'remove-att') {
                        removeInlineAttachment(btn.getAttribute('data-file-id'));
                    } else if (cAct === 'popout') {
                        popoutInlineComposer();
                    } else if (cAct === 'discard') {
                        discardInlineComposer();
                    }
                });
            });

            var sigActionHost = composerSlot.querySelector('.satek-cv-composer');
            if (sigActionHost) {
                sigActionHost.addEventListener('click', function (ev) {
                    var sigTarget = ev.target && ev.target.closest ? ev.target.closest('[data-sig-action]') : null;
                    if (!sigTarget) {
                        return;
                    }
                    ev.preventDefault();
                    ev.stopPropagation();
                    var sAct = sigTarget.getAttribute('data-sig-action');
                    if (sAct === 'pick') {
                        c.includeSig = true;
                        c.sigManualChosen = true;
                        c.sigIdentityId = sigTarget.getAttribute('data-sig-id') || c.from;
                        c.sigMenuOpen = false;
                        refreshSignatureUiInPlace(c);
                    } else if (sAct === 'none') {
                        c.includeSig = false;
                        c.sigIdentityId = 'none';
                        c.sigMenuOpen = false;
                        refreshSignatureUiInPlace(c);
                    } else if (sAct === 'manage') {
                        c.sigMenuOpen = false;
                        refreshSignatureUiInPlace(c);
                        openInlineSignatureModal(c);
                    }
                });
            }

            // Render read-only quote preview iframe when expanded inside composer
            if (c.quotePreviewOpen && c.quoteHtml) {
                var qSlot = composerSlot.querySelector('.satek-cv-comp-quote-slot');
                if (qSlot) {
                    mountQuotePreviewIframe(qSlot, c.quoteHtml);
                }
            }

            if (scrollIntoView) {
                var compCard = composerSlot.querySelector('.satek-cv-composer');
                if (compCard) {
                    compCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                }
            }
        }

        function mountQuotePreviewIframe(slot, rawQuoteHtml) {
            slot.innerHTML = '';
            var iframe = document.createElement('iframe');
            iframe.className = 'satek-cv-frame satek-cv-quote-preview-frame';
            iframe.setAttribute('sandbox', 'allow-same-origin allow-popups allow-popups-to-escape-sandbox');
            iframe.setAttribute('scrolling', 'no');
            iframe.style.height = '44px';
            iframe.srcdoc = buildIframeCss(dark, satekDark) + '<div class="message-htmlpart">' + sanitizeHtmlForSrcdoc(rawQuoteHtml) + '</div></body></html>';
            iframe.addEventListener('load', function () {
                try {
                    var doc = iframe.contentDocument;
                    if (doc && doc.body) {
                        var h = Math.max(doc.body.scrollHeight || 0, doc.documentElement.scrollHeight || 0);
                        iframe.style.height = Math.min(280, Math.max(44, h + 4)) + 'px';
                    }
                } catch (e) { /* ignore */ }
            });
            slot.appendChild(iframe);
            composerPreviewIframe = iframe;
        }

        function uploadInlineFiles(fileList) {
            var c = state.inlineComposer;
            if (!c || !c.composeId || !data.endpoints.upload_attach) {
                return;
            }
            c.uploading = true;
            c.error = null;
            renderComposer(false);

            var token = activeRequestToken();
            var chain = Promise.resolve();
            Array.prototype.forEach.call(fileList, function (file) {
                chain = chain.then(function () {
                    var fd = new FormData();
                    fd.append('_token', token);
                    fd.append('_compose_id', c.composeId);
                    fd.append('_file', file);
                    return fetch(data.endpoints.upload_attach, {
                        method: 'POST',
                        credentials: 'same-origin',
                        headers: { 'X-Roundcube-Request': token },
                        body: fd
                    }).then(function (resp) {
                        return resp.json().catch(function () { return null; }).then(function (json) {
                            if (!resp.ok || !json || !json.ok || !json.attachment) {
                                throw new Error((json && json.error) || getLabel('send_failed'));
                            }
                            c.attachments.push(json.attachment);
                            c.hasUserUploadedFiles = true;
                        });
                    });
                });
            });

            chain.then(function () {
                c.uploading = false;
                updateComposerDirty(c);
                renderComposer(false);
            }).catch(function (err) {
                c.uploading = false;
                c.error = (err && err.message) ? err.message : getLabel('send_failed');
                renderComposer(false);
            });
        }

        function removeInlineAttachment(fileId) {
            var c = state.inlineComposer;
            if (!c || !fileId) {
                return;
            }
            c.attachments = c.attachments.filter(function (a) { return String(a.id) !== String(fileId); });
            updateComposerDirty(c);
            renderComposer(false);
            postRoundcubeAction(data.endpoints.delete_attach, {
                _compose_id: c.composeId,
                _file_id: fileId
            }).catch(function () {});
        }

        function popoutInlineComposer() {
            var c = state.inlineComposer;
            if (!c || !c.composeId || !data.endpoints.popout_compose) {
                return;
            }
            syncInlineEditorToState(c);
            postRoundcubeAction(data.endpoints.popout_compose, {
                _compose_id: c.composeId,
                _mode: c.mode,
                _from: c.from || '',
                _to: c.to || '',
                _cc: c.cc || '',
                _bcc: c.bcc || '',
                _subject: c.subject || '',
                _body: c.isHtml ? (c.bodyHtml || '') : (c.body || ''),
                _is_html: c.isHtml ? '1' : '0',
                _include_sig: c.includeSig ? '1' : '0',
                _sig_identity: c.sigIdentityId || '',
                _include_quote: c.includeQuote ? '1' : '0'
            }).then(function (resp) {
                return resp.json().catch(function () { return null; }).then(function (json) {
                    return { ok: resp.ok, json: json };
                });
            }).then(function (res) {
                if (!res.ok || !res.json || !res.json.ok) {
                    c.error = (res.json && res.json.error) || getLabel('send_failed');
                    renderComposer(false);
                    return;
                }
                c.dirty = false;
                var targetRc = getParentRc() || window.rcmail;
                if (targetRc && typeof targetRc.open_compose_step === 'function') {
                    targetRc.open_compose_step({ _id: c.composeId, _mbox: c.refMbox });
                } else {
                    window.open(res.json.popout_url, '_top');
                }
            }).catch(function () {
                c.error = getLabel('send_failed');
                renderComposer(false);
            });
        }

        function discardInlineComposer() {
            var c = state.inlineComposer;
            if (!c) {
                return;
            }
            syncInlineEditorToState(c);
            if (c.dirty && !window.confirm(getLabel('discard_confirm'))) {
                return;
            }
            destroyInlineEditor();
            var cid = c.composeId;
            c.dirty = false;
            state.inlineComposer = null;
            renderThreadOnly();
            renderComposer(false);
            if (cid && data.endpoints.discard_reply) {
                postRoundcubeAction(data.endpoints.discard_reply, { _compose_id: cid }).catch(function () {});
            }
        }

        function submitInlineComposer() {
            var c = state.inlineComposer;
            if (!c || c.sending || c.uploading) {
                return;
            }
            syncInlineEditorToState(c);
            if (!c.to.trim() && !c.cc.trim() && !c.bcc.trim()) {
                c.error = getLabel('recipient_required') || 'Recipient required';
                c.errorField = 'to';
                renderComposer(false);
                focusComposerTarget('to');
                return;
            }

            c.sending = true;
            c.error = null;
            c.errorField = null;
            renderComposer(false);

            postRoundcubeAction(data.endpoints.send_reply, {
                _compose_id: c.composeId,
                _mode: c.mode,
                _from: c.from || '',
                _to: c.to || '',
                _cc: c.cc || '',
                _bcc: c.bcc || '',
                _subject: c.subject || '',
                _body: c.isHtml ? (c.bodyHtml || '') : (c.body || ''),
                _is_html: c.isHtml ? '1' : '0',
                _include_sig: c.includeSig ? '1' : '0',
                _sig_identity: c.sigIdentityId || '',
                _include_quote: c.includeQuote ? '1' : '0'
            }).then(function (resp) {
                return resp.json().catch(function () { return null; }).then(function (json) {
                    return { ok: resp.ok, json: json };
                });
            }).then(function (result) {
                if (!result.ok || !result.json || !result.json.ok || !result.json.message) {
                    c.sending = false;
                    c.error = (result.json && result.json.error) || getLabel('send_failed');
                    c.errorField = (result.json && result.json.field) || null;
                    renderComposer(false);
                    if (c.errorField === 'to') {
                        focusComposerTarget('to');
                    }
                    return;
                }

                var payload = result.json;
                var newMsg = payload.message;
                var newBody = payload.body;

                // Mark referenced card answered & collapse previous read cards for calm Gmail flow
                var refMsg = findMsg(c.refMsgId);
                if (refMsg) {
                    if (c.mode === 'reply' || c.mode === 'reply-all') {
                        refMsg.flags.answered = true;
                        syncParentRowFlag(refMsg, 'replied', true);
                    } else if (c.mode === 'forward') {
                        syncParentRowFlag(refMsg, 'forwarded', true);
                    }
                }
                state.messages.forEach(function (m) {
                    if (m.flags && m.flags.seen) {
                        m.is_expanded = false;
                    }
                });

                newMsg.is_expanded = true;
                newMsg.body_loaded = true;
                if (newBody) {
                    state.bodies[newMsg.id] = newBody;
                }
                state.messages.push(newMsg);
                data.total_count = (data.total_count || state.messages.length - 1) + 1;

                c.dirty = false;
                state.inlineComposer = null;

                renderThreadOnly();
                renderComposer(false);
                showToast(getLabel('sent_success'), false);

                var newCard = messagesWrap.querySelector('.satek-cv-card[data-id="' + cssEsc(newMsg.id) + '"]');
                if (newCard) {
                    newCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                }

                // Refresh Sent list cleanly if user happens to be viewing Sent folder
                var prc = getParentRc();
                if (prc && prc.env && payload.sent_mbox && prc.env.mailbox === payload.sent_mbox && typeof prc.http_get === 'function') {
                    prc.http_get('check-recent', { _mbox: payload.sent_mbox });
                }
            }).catch(function () {
                c.sending = false;
                c.error = getLabel('send_failed');
                renderComposer(false);
            });
        }

        function openComposeForMsg(msg, mode) {
            var targetRc = getParentRc() || window.rcmail;
            var params = { _mbox: msg.mbox };
            if (mode === 'draft') {
                params._draft_uid = msg.uid;
            } else if (mode === 'forward') {
                params._forward_uid = msg.uid;
            } else if (mode === 'reply-all') {
                params._reply_uid = msg.uid;
                params._all = 'all';
            } else {
                params._reply_uid = msg.uid;
            }
            if (targetRc && typeof targetRc.open_compose_step === 'function') {
                targetRc.open_compose_step(params);
                return;
            }
            var qs = Object.keys(params).map(function (k) {
                return encodeURIComponent(k) + '=' + encodeURIComponent(params[k]);
            }).join('&');
            var base = data.endpoints.compose;
            window.open(base + (base.indexOf('?') === -1 ? '?' : '&') + qs, '_top');
        }

        function openStandaloneMsg(msg) {
            var base = data.endpoints.show;
            var url = base + (base.indexOf('?') === -1 ? '?' : '&')
                + '_mbox=' + encodeURIComponent(msg.mbox)
                + '&_uid=' + encodeURIComponent(msg.uid);
            window.open(url, '_blank', 'noopener,noreferrer');
        }

        root.addEventListener('click', function (e) {
            var actionEl = e.target.closest('[data-action]');
            if (!actionEl) {
                if (state.activeMenuId) {
                    state.activeMenuId = null;
                    render();
                }
                return;
            }

            // Do not collapse card when clicking nested buttons
            if (e.target.closest('.satek-cv-star, .satek-cv-details-toggle, .satek-cv-more-btn, .satek-cv-more-menu, .satek-cv-reply-btn, .satek-cv-edit-chip')) {
                if (actionEl.getAttribute('data-action') === 'toggle-card') {
                    return;
                }
            }

            e.stopPropagation();
            var act = actionEl.getAttribute('data-action');
            var id = actionEl.getAttribute('data-id');
            var msg = id ? findMsg(id) : null;

            if (act === 'toggle-all') {
                var anyCollapsed = state.messages.some(function (m) { return !m.is_expanded; });
                state.showAllOlder = true;
                state.activeMenuId = null;
                state.messages.forEach(function (m, idx) {
                    m.is_expanded = anyCollapsed || idx === state.messages.length - 1;
                    if (m.is_expanded && !m.flags.seen) {
                        markMessageRead(m, true);
                    }
                });
                render();
                return;
            }

            if (act === 'show-older') {
                state.showAllOlder = true;
                state.messages.forEach(function (m) { m.is_expanded = true; });
                render();
                return;
            }

            if (!msg) {
                return;
            }

            if (act === 'toggle-card') {
                if (state.messages.length <= 1 && msg.is_expanded) {
                    return;
                }
                state.activeMenuId = null;
                msg.is_expanded = !msg.is_expanded;
                if (msg.is_expanded && !msg.flags.seen) {
                    markMessageRead(msg, true);
                }
                render();
            } else if (act === 'star') {
                toggleStar(msg);
            } else if (act === 'toggle-details') {
                state.detailsOpen[id] = !state.detailsOpen[id];
                render();
            } else if (act === 'toggle-menu') {
                state.activeMenuId = (state.activeMenuId === id) ? null : id;
                render();
            } else if (act === 'allow-remote' || act === 'retry-load') {
                fetchMessageBody(id, act === 'allow-remote');
            } else if (act === 'reply' || act === 'reply-all' || act === 'forward') {
                state.activeMenuId = null;
                openInlineComposer(msg, act);
            } else if (act === 'edit-draft') {
                state.activeMenuId = null;
                openComposeForMsg(msg, 'draft');
            } else if (act === 'mark-unread') {
                state.activeMenuId = null;
                markMessageRead(msg, false);
                msg.is_expanded = false;
                render();
            } else if (act === 'open-standalone') {
                state.activeMenuId = null;
                openStandaloneMsg(msg);
                render();
            } else if (act === 'delete') {
                state.activeMenuId = null;
                deleteCardMessage(msg);
            }
        });

        root.addEventListener('keydown', function (e) {
            if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('satek-cv-collapsed-row')) {
                e.preventDefault();
                e.target.click();
            } else if (e.key === 'Escape') {
                if (state.activeMenuId) {
                    state.activeMenuId = null;
                    render();
                } else if (state.inlineComposer && state.inlineComposer.sigMenuOpen) {
                    state.inlineComposer.sigMenuOpen = false;
                    refreshSignatureUiInPlace(state.inlineComposer);
                }
            }
        });

        document.addEventListener('click', function (e) {
            if (state.activeMenuId && !e.target.closest('.satek-cv-more-wrap')) {
                state.activeMenuId = null;
                render();
            }
            if (state.inlineComposer && state.inlineComposer.sigMenuOpen && !e.target.closest('.satek-cv-sig-wrap')) {
                state.inlineComposer.sigMenuOpen = false;
                refreshSignatureUiInPlace(state.inlineComposer);
            }
        });

        // Live sync Dark Mode into all mounted srcdoc iframes and inline TinyMCE editor
        var syncThemeToIframes = function () {
            var nextDark = isDarkModeActive();
            if (nextDark === dark) {
                return;
            }
            dark = nextDark;
            var inlineEd = getInlineEditor();
            if (inlineEd) {
                syncInlineEditorDarkMode(inlineEd);
            }
            var allFrames = openIframes.slice();
            if (composerPreviewIframe) {
                allFrames.push({ iframe: composerPreviewIframe });
            }
            allFrames.forEach(function (entry) {
                try {
                    var doc = entry.iframe.contentDocument;
                    var styleEl = doc && doc.querySelector('head > style');
                    if (styleEl) {
                        var tmp = buildIframeCss(dark, satekDark);
                        var m = tmp.match(/<style>([\s\S]*?)<\/style>/i);
                        if (m) {
                            styleEl.textContent = m[1];
                        }
                    }
                } catch (err) { /* ignore */ }
            });
        };

        window.addEventListener('beforeunload', function (e) {
            if (state.inlineComposer && state.inlineComposer.dirty) {
                e.preventDefault();
                e.returnValue = '';
            }
        });

        if (typeof MutationObserver === 'function') {
            new MutationObserver(syncThemeToIframes).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
            try {
                if (window.parent && window.parent !== window) {
                    new MutationObserver(syncThemeToIframes).observe(window.parent.document.documentElement, { attributes: true, attributeFilter: ['class'] });
                }
            } catch (err) { /* ignore */ }
        }

        window.SatekConversation = { state: state, render: render };
        render();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initConversationView);
    } else {
        initConversationView();
    }
})();

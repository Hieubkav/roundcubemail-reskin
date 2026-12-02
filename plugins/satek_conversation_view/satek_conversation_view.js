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
            if (data && data.enabled && Array.isArray(data.messages) && data.messages.length >= 2) {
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

        return '<!DOCTYPE html><html><head><meta charset="utf-8"><style>'
            + 'html,body{margin:0;padding:0;background:transparent;font-family:"Be Vietnam Pro",system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;font-size:14px;line-height:1.62;color:' + plainText + ';overflow:hidden;}'
            + 'img{max-width:100%;height:auto;}'
            + 'a{color:' + linkColor + ';text-decoration:underline;text-underline-offset:2px;}'
            + 'pre,.pre{white-space:pre-wrap;word-break:break-word;font-family:"Be Vietnam Pro",system-ui,sans-serif;margin:0;font-size:14px;line-height:1.62;}'
            + '.message-part{padding:2px 0;background:' + plainSurface + ';color:' + plainText + ';}'
            + '.message-part blockquote{margin:8px 0;padding:8px 12px;border:0;border-left:3px solid ' + accent + ';background:' + plainQuoteBg + ';border-radius:0 8px 8px 0;color:' + plainQuoteText + ';font-size:0.93em;}'
            + '.message-htmlpart{background:#ffffff;color:#1f2933;border-radius:8px;padding:12px 14px;overflow-x:auto;}'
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
            extwinBtn: document.querySelector('#message-header > .subject a.extwin')
        };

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
        document.body.classList.add('satek-conv-active');
        frameContent.innerHTML = '';
        var root = document.createElement('div');
        root.id = 'satek-conv-root';
        root.className = 'satek-conv-root';
        frameContent.appendChild(root);

        var openIframes = [];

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
            var hue = typeof from.hue === 'number' ? from.hue : 168;
            var style = '--satek-av-hue:' + hue + ';';
            return '<div class="satek-cv-avatar" style="' + style + '" aria-hidden="true">' + escapeHtml(from.initials || '?') + '</div>';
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

                    var syncHeight = function () {
                        if (!doc.documentElement || !doc.body) {
                            return;
                        }
                        var h = Math.max(doc.body.scrollHeight || 0, doc.documentElement.scrollHeight || 0);
                        if (h > 0) {
                            iframe.style.height = (h + 4) + 'px';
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
                        var rafId = 0;
                        new ResizeObserver(function () {
                            if (rafId) {
                                cancelAnimationFrame(rafId);
                            }
                            rafId = requestAnimationFrame(syncHeight);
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
            var anyCollapsed = state.messages.some(function (m) { return !m.is_expanded; });

            var headerHtml = '<div class="satek-cv-header">'
                + '<div class="satek-cv-title-row">'
                + '<h2 class="satek-cv-subject">' + escapeHtml(data.subject || '') + '</h2>'
                + '<span class="satek-cv-total-pill">' + escapeHtml(getLabel('messages_count', { nr: data.total_count || total })) + '</span>'
                + '</div>'
                + '<div class="satek-cv-header-tools">'
                + '<button type="button" class="satek-cv-tool-btn" data-action="toggle-all">'
                + escapeHtml(anyCollapsed ? getLabel('expand_all') : getLabel('collapse_all'))
                + '</button>'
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
            if (lastMsg) {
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

            root.innerHTML = headerHtml + '<div class="satek-cv-list">' + cardsHtml + '</div>' + bottomHtml;

            if (state.extwinBtn) {
                var tools = root.querySelector('.satek-cv-header-tools');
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
                    var slot = root.querySelector('.satek-cv-card[data-id="' + cssEsc(m.id) + '"] .satek-cv-body-slot');
                    if (slot) {
                        mountBodyIframe(slot, m, bodyData);
                    }
                } else if (!state.loading[m.id] && !state.errors[m.id]) {
                    fetchMessageBody(m.id, false);
                }
            });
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
            var bodyData = state.bodies[msg.id];
            var isLoading = !!state.loading[msg.id];
            var errText = state.errors[msg.id];
            var detailsShown = !!state.detailsOpen[msg.id];
            var menuOpen = (state.activeMenuId === msg.id);

            var cardCls = 'satek-cv-card'
                + (isExpanded ? ' is-expanded' : ' is-collapsed')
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
                openComposeForMsg(msg, act);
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
            } else if (e.key === 'Escape' && state.activeMenuId) {
                state.activeMenuId = null;
                render();
            }
        });

        document.addEventListener('click', function (e) {
            if (state.activeMenuId && !e.target.closest('.satek-cv-more-wrap')) {
                state.activeMenuId = null;
                render();
            }
        });

        // Live sync Dark Mode into all mounted srcdoc iframes when user clicks moon icon
        var syncThemeToIframes = function () {
            var nextDark = isDarkModeActive();
            if (nextDark === dark) {
                return;
            }
            dark = nextDark;
            openIframes.forEach(function (entry) {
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

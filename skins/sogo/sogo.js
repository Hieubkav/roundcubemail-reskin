/**
 * Satek skin enhancements (inherits Elastic UI).
 * - Replaces Roundcube logo with sleek SOGo user card & date widget in desktop topbar/sidebar
 * - Adds a single green circular Compose FAB inside #layout-list on desktop mail view
 * - Automatically opens the HTML Rich Text Editor (TinyMCE) when composing a new message
 * - Syncs dark-mode state into the empty watermark iframe
 */
(function () {
    'use strict';

    try {
        document.cookie = 'rc_skin=sogo;path=/;max-age=31536000;samesite=lax';
    } catch (e) { /* ignore */ }

    // Gmail-inspired thread indentation, cross-folder count badges, 1-line snippet + attachment chips, and hover sync
    function patchThreadList() {
        var rc = window.rcmail;
        if (!rc || rc._sogoThreadPatched) {
            return;
        }
        rc._sogoThreadPatched = true;
        rc.calculate_thread_padding = function (level) {
            var depth = Math.max(1, Math.min(4, Number(level) || 1));
            return (6 + (depth - 1) * 12) + 'px';
        };

        // Always hide Display mode ("Danh sach / Chu de thu") and keep threading locked to 1
        function lockListOptionsMode() {
            var modeSel = document.querySelector('#listoptions-menu #listoptions-threads, #listoptions-menu select[name="mode"]');
            if (modeSel) {
                modeSel.value = 'threads';
                var row = modeSel.closest ? modeSel.closest('.form-group, .row') : null;
                if (row) {
                    row.classList.add('sogo-hidden-listmode');
                }
            }
        }
        lockListOptionsMode();

        if (typeof rc.set_list_options === 'function' && !rc._sogoLockThreadOpt) {
            rc._sogoLockThreadOpt = true;
            var origSetListOptions = rc.set_list_options;
            rc.set_list_options = function (cols, sort_col, sort_order, threads, layout) {
                var lockedThreads = (rc.env && rc.env.threads === false) ? threads : 1;
                return origSetListOptions.call(this, cols, sort_col, sort_order, lockedThreads, layout);
            };
        }

        if (window.jQuery && !document.documentElement.dataset.sogoListOptHooked) {
            document.documentElement.dataset.sogoListOptHooked = '1';
            window.jQuery(document).on('dialogopen', '.ui-dialog', function () {
                var modeSel = this.querySelector('select[name="mode"], #listoptions-threads-clone, #listoptions-threads');
                if (modeSel) {
                    modeSel.value = 'threads';
                    var row = modeSel.closest ? modeSel.closest('.form-group, .row') : null;
                    if (row) {
                        row.classList.add('sogo-hidden-listmode');
                    }
                }
            });
        }

        var syncPending = false;
        function syncThreadMetadata() {
            syncPending = false;
            var tbody = document.querySelector('#messagelist > tbody');
            if (!tbody) {
                return;
            }
            var rows = tbody.children;
            var rcRows = rc.message_list && rc.message_list.rows ? rc.message_list.rows : {};
            var convMap = (rc.env && rc.env.satek_conv_list && typeof rc.env.satek_conv_list === 'object')
                ? rc.env.satek_conv_list
                : null;
            var curRoot = null;
            var curCount = 0;
            var lastChild = null;

            function ensureSenderWrap(subjCell, fromto) {
                if (!subjCell || !fromto) {
                    return null;
                }
                var wrap = fromto.parentElement;
                if (wrap && wrap.classList && wrap.classList.contains('sogo-sender-wrap')) {
                    return wrap;
                }
                wrap = document.createElement('span');
                wrap.className = 'sogo-sender-wrap skip-on-drag';
                subjCell.insertBefore(wrap, fromto);
                wrap.appendChild(fromto);
                return wrap;
            }

            function syncRowInlineMeta(tr, subjCell, isRoot) {
                if (!tr || !subjCell) {
                    return null;
                }
                var uid = tr.uid;
                var meta = (convMap && uid !== undefined && uid !== null) ? (convMap[String(uid)] || null) : null;
                var fromto = subjCell.querySelector('span.fromto');
                var wrap = ensureSenderWrap(subjCell, fromto);

                if (fromto) {
                    if (isRoot && meta && meta.participants_text) {
                        if (fromto.dataset.sogoOrigHtml === undefined) {
                            fromto.dataset.sogoOrigHtml = fromto.innerHTML;
                        }
                        if (fromto.textContent !== meta.participants_text) {
                            fromto.textContent = meta.participants_text;
                            fromto.setAttribute('title', meta.participants_text);
                        }
                    } else if (fromto.dataset.sogoOrigHtml !== undefined && (!meta || !meta.participants_text)) {
                        fromto.innerHTML = fromto.dataset.sogoOrigHtml;
                    }
                }

                // Clean thread subject (drop leading Re: on multi-message threads just like Gmail)
                var subjSpan = subjCell.querySelector('span.subject');
                var subjTextEl = subjSpan ? (subjSpan.querySelector('a > span') || subjSpan.querySelector('a')) : null;
                if (subjTextEl) {
                    if (isRoot && meta && meta.subject_clean) {
                        if (subjTextEl.dataset.sogoOrigSubj === undefined) {
                            subjTextEl.dataset.sogoOrigSubj = subjTextEl.textContent;
                        }
                        if (subjTextEl.textContent !== meta.subject_clean) {
                            subjTextEl.textContent = meta.subject_clean;
                        }
                    } else if (subjTextEl.dataset.sogoOrigSubj !== undefined && (!meta || !meta.subject_clean)) {
                        subjTextEl.textContent = subjTextEl.dataset.sogoOrigSubj;
                    }
                }

                // 1-line PREVIEW snippet right after subject link (" - snippet" matching Gmail)
                var snipEl = subjCell.querySelector('span.sogo-snippet');
                var snippetText = (meta && meta.snippet) ? String(meta.snippet) : '';
                if (snippetText && subjSpan) {
                    if (!snipEl) {
                        snipEl = document.createElement('span');
                        snipEl.className = 'sogo-snippet';
                        subjSpan.insertAdjacentElement('afterend', snipEl);
                    }
                    var formattedSnip = '\u00A0-\u00A0' + snippetText;
                    if (snipEl.textContent !== formattedSnip) {
                        snipEl.textContent = formattedSnip;
                    }
                    tr.classList.add('sogo-has-snippet');
                } else {
                    if (snipEl && snipEl.parentNode) {
                        snipEl.parentNode.removeChild(snipEl);
                    }
                    tr.classList.remove('sogo-has-snippet');
                }

                // Update date on root row to latest message timestamp in the conversation
                var dateSpan = subjCell.querySelector('span.date');
                if (dateSpan) {
                    if (isRoot && meta && meta.latest_date) {
                        if (dateSpan.dataset.sogoOrigDate === undefined) {
                            dateSpan.dataset.sogoOrigDate = dateSpan.textContent;
                        }
                        if (dateSpan.textContent !== meta.latest_date) {
                            dateSpan.textContent = meta.latest_date;
                        }
                    } else if (dateSpan.dataset.sogoOrigDate !== undefined && (!meta || !meta.latest_date)) {
                        dateSpan.textContent = dateSpan.dataset.sogoOrigDate;
                    }
                }

                // Right-aligned paperclip chip mirrored cleanly from td.flags or conversation timeline
                var flagAttInner = tr.querySelector('td.flags > span.attachment > span');
                var hasAnyAtt = !!(flagAttInner || (isRoot && meta && meta.has_attachments));
                var attachChip = subjCell.querySelector('span.sogo-row-attach');
                if (hasAnyAtt) {
                    if (!attachChip) {
                        attachChip = document.createElement('span');
                        attachChip.className = 'sogo-row-attach';
                        attachChip.setAttribute('aria-hidden', 'true');
                        if (dateSpan && dateSpan.parentNode === subjCell) {
                            subjCell.insertBefore(attachChip, dateSpan);
                        } else {
                            subjCell.appendChild(attachChip);
                        }
                    }
                    var attTitle = flagAttInner ? (flagAttInner.getAttribute('title') || '') : '';
                    if (attTitle) {
                        attachChip.setAttribute('title', attTitle);
                    }
                } else if (attachChip && attachChip.parentNode) {
                    attachChip.parentNode.removeChild(attachChip);
                }

                // Ensure every row always exposes a clickable Star in td.flags even when coltypes.flag starts hidden
                var flagsCell = tr.querySelector('td.flags');
                if (flagsCell) {
                    var rcRow = (uid !== undefined && rcRows[uid]) ? rcRows[uid] : null;
                    var existingFlag = flagsCell.querySelector('span.flagged, span.unflagged');
                    if (!existingFlag) {
                        var isFlagged = tr.classList.contains('flagged') || !!(rcRow && rcRow.flagged);
                        var flagState = isFlagged ? 'flagged' : 'unflagged';
                        var flagLabel = (typeof rc.get_label === 'function') ? rc.get_label(flagState) : '';
                        existingFlag = document.createElement('span');
                        existingFlag.id = 'flagicn' + (tr.id || ('rcmrow' + String(uid || '')));
                        existingFlag.className = flagState;
                        if (flagLabel) {
                            existingFlag.setAttribute('title', flagLabel);
                            existingFlag.setAttribute('aria-label', flagLabel);
                        }
                        existingFlag.onclick = function (e) {
                            if (e) {
                                if (typeof e.preventDefault === 'function') { e.preventDefault(); }
                                if (typeof e.stopPropagation === 'function') { e.stopPropagation(); }
                            }
                            if (rc && typeof rc.command === 'function') {
                                rc.command('toggle_flag', uid);
                            }
                            return false;
                        };
                        flagsCell.insertBefore(existingFlag, flagsCell.firstChild);
                    }
                    if (rcRow && !rcRow.flagicon) {
                        rcRow.flagicon = existingFlag;
                    }
                }

                return { meta: meta, wrap: wrap, fromto: fromto };
            }

            function finalizeGroup() {
                if (lastChild) {
                    lastChild.classList.add('sogo-thread-last');
                }
                if (curRoot) {
                    var subjCell = curRoot.querySelector('td.subject');
                    var fromto = subjCell && subjCell.querySelector('span.fromto');
                    var wrap = ensureSenderWrap(subjCell, fromto);
                    var uid = curRoot.uid;
                    var rowObj = (uid !== undefined && rcRows[uid]) ? rcRows[uid] : null;
                    var meta = (convMap && uid !== undefined && uid !== null) ? (convMap[String(uid)] || null) : null;
                    var badgeCount = curCount;
                    if (meta && typeof meta.total_count === 'number') {
                        badgeCount = Math.max(curCount, meta.total_count);
                    } else if (rowObj && rowObj.has_children) {
                        badgeCount = Math.max(curCount, 1 + Number(rowObj.has_children));
                    }

                    var existing = subjCell && subjCell.querySelector('.sogo-thread-count');
                    if (badgeCount > 1 && wrap) {
                        if (!existing) {
                            existing = document.createElement('span');
                            existing.className = 'sogo-thread-count';
                        }
                        if (existing.parentNode !== wrap || existing.previousElementSibling !== fromto) {
                            wrap.appendChild(existing);
                        }
                        existing.textContent = String(badgeCount);
                    } else if (existing && existing.parentNode) {
                        existing.parentNode.removeChild(existing);
                    }
                }
            }

            for (var i = 0; i < rows.length; i++) {
                var tr = rows[i];
                if (tr.tagName !== 'TR') {
                    continue;
                }
                tr.classList.remove('sogo-thread-child', 'sogo-thread-last');
                var rowSubj = tr.querySelector('td.subject');
                var uid = tr.uid;
                var rowObj = (uid !== undefined && rcRows[uid]) ? rcRows[uid] : null;
                var depth = rowObj ? (rowObj.depth || 0) : (tr.querySelector('td.subject[style*="padding-left"]') ? 1 : 0);

                syncRowInlineMeta(tr, rowSubj, depth <= 0);

                if (depth > 0) {
                    tr.classList.add('sogo-thread-child');
                    curCount++;
                    lastChild = tr;
                } else {
                    finalizeGroup();
                    curRoot = tr;
                    curCount = 1;
                    lastChild = null;
                }
            }
            finalizeGroup();

            // Gmail shows 1 consolidated row per thread by default (collapse expanded Dovecot child rows cleanly)
            if (rc._sogoHasNewListRows && !rc._sogoUserToggledThreads && rc.message_list && typeof rc.message_list.collapse_all === 'function') {
                var visibleChild = tbody.querySelector('tr.sogo-thread-child:not([style*="display: none"]):not([style*="display:none"])');
                if (visibleChild) {
                    rc._sogoHasNewListRows = false;
                    rc.message_list.collapse_all();
                } else {
                    rc._sogoHasNewListRows = false;
                }
            }
        }

        function scheduleThreadSync() {
            if (syncPending) {
                return;
            }
            syncPending = true;
            var raf = window.requestAnimationFrame || function (fn) { return setTimeout(fn, 16); };
            raf(syncThreadMetadata);
        }

        var thrMenu = document.getElementById('threadselect-menu');
        if (thrMenu && !thrMenu.dataset.sogoBound) {
            thrMenu.dataset.sogoBound = '1';
            thrMenu.addEventListener('click', function (e) {
                var a = e.target && e.target.closest ? e.target.closest('a.expand') : null;
                if (a && (a.classList.contains('all') || a.classList.contains('unread'))) {
                    rc._sogoUserToggledThreads = true;
                } else if (a && a.classList.contains('none')) {
                    rc._sogoUserToggledThreads = false;
                }
            }, true);
        }

        if (typeof rc.addEventListener === 'function') {
            rc.addEventListener('insertrow', function (p) {
                if (p && p.row && p.row.obj && p.row.depth > 0) {
                    p.row.obj.classList.add('sogo-thread-child');
                }
                rc._sogoHasNewListRows = true;
                scheduleThreadSync();
            });
            rc.addEventListener('selectfolder', function () {
                rc._sogoUserToggledThreads = false;
                rc._sogoHasNewListRows = true;
            });
            rc.addEventListener('init_threads', scheduleThreadSync);
            rc.addEventListener('listupdate', scheduleThreadSync);
            rc.addEventListener('expandcollapse', scheduleThreadSync);
            rc.addEventListener('skin-message-list-hover-menu', function (p) {
                if (!p || !p.record) {
                    return;
                }
                var tbodyEl = p.record.parentElement;
                if (tbodyEl) {
                    var prev = tbodyEl.querySelector('tr.sogo-row-hovered');
                    if (prev && prev !== p.record) {
                        prev.classList.remove('sogo-row-hovered');
                    }
                }
                p.record.classList.add('sogo-row-hovered');
                if (!p.record.dataset.sogoHoverBound) {
                    p.record.dataset.sogoHoverBound = '1';
                    p.record.addEventListener('mouseleave', function (ev) {
                        var rel = ev.relatedTarget;
                        if (!rel || !rel.closest || !rel.closest('.listing-hover-menu')) {
                            p.record.classList.remove('sogo-row-hovered');
                        }
                    });
                }
                var wrap = p.menu && p.menu[0] && p.menu[0].parentElement;
                if (wrap && !wrap.dataset.sogoHoverWrapBound) {
                    wrap.dataset.sogoHoverWrapBound = '1';
                    wrap.addEventListener('mouseleave', function () {
                        var active = wrap.querySelector('tr.sogo-row-hovered');
                        if (active) {
                            active.classList.remove('sogo-row-hovered');
                        }
                    });
                }
            });
        }
    }
    patchThreadList();

    function escapeHtml(str) {
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function decodeEntities(str) {
        return String(str)
            .replace(/&nbsp;/g, ' ')
            .replace(/&gt;/g, '>')
            .replace(/&lt;/g, '<')
            .replace(/&amp;/g, '&');
    }

    // Max quoted lines shown before collapsing (long quotes like cPanel notices).
    var SOGO_QUOTE_PREVIEW_LINES = 8;
    var SOGO_QUOTE_PREVIEW_CHARS = 1200;

    function replyPlaceholderText() {
        var lang = (document.documentElement.getAttribute('lang') || navigator.language || 'vi').toLowerCase();
        return lang.indexOf('vi') === 0 ? 'Nhập nội dung trả lời tại đây...' : 'Type your reply here...';
    }

    function inboxShortcutLabel() {
        var lang = (document.documentElement.getAttribute('lang') || navigator.language || 'vi').toLowerCase();
        return lang.indexOf('vi') === 0 ? 'Về hộp thư' : 'Back to Inbox';
    }

    function settingsShortcutLabel() {
        var lang = (document.documentElement.getAttribute('lang') || navigator.language || 'vi').toLowerCase();
        return lang.indexOf('vi') === 0 ? 'Thiết lập cấu hình' : 'Settings';
    }

    function quoteToggleText(expanded) {
        var lang = (document.documentElement.getAttribute('lang') || navigator.language || 'vi').toLowerCase();
        if (lang.indexOf('vi') === 0) {
            return expanded ? '— Thu gọn nội dung trích dẫn —' : '... Hiển thị nội dung trích dẫn ...';
        }
        return expanded ? '— Collapse quoted message —' : '... Show quoted message ...';
    }

    function makeQuoteToggle(editor, quote) {
        var btn = editor.dom.create('button', {
            'type': 'button',
            'class': 'sogo-quote-toggle',
            'contenteditable': 'false',
            'data-mce-bogus': '1'
        });
        btn.textContent = quoteToggleText(false);
        btn.addEventListener('click', function (e) {
            e.preventDefault();
            e.stopPropagation();
            var collapsed = quote.classList.toggle('sogo-collapsed');
            btn.textContent = quoteToggleText(!collapsed);
            try { editor.nodeChanged(); } catch (err) { }
        });
        return btn;
    }

    function collapseLongQuote(editor, quote) {
        if (!quote || quote.getAttribute('data-sogo-collapse') === '1') {
            return;
        }
        quote.setAttribute('data-sogo-collapse', '1');
        var textLen = (quote.textContent || '').replace(/\s+/g, ' ').length;
        var blocks = quote.querySelectorAll('p, div, li');
        if (textLen < SOGO_QUOTE_PREVIEW_CHARS && blocks.length <= SOGO_QUOTE_PREVIEW_LINES + 2) {
            return;
        }
        quote.classList.add('sogo-quote', 'sogo-collapsed');
        var toggle = makeQuoteToggle(editor, quote);
        quote.parentNode.insertBefore(toggle, quote.nextSibling);
    }

    // Expand collapsed quotes + drop helper buttons so sent mail keeps full quote.
    function expandQuotesForSend(bodyEl) {
        var toggles = bodyEl.querySelectorAll('.sogo-quote-toggle');
        for (var i = 0; i < toggles.length; i++) {
            if (toggles[i].parentNode) {
                toggles[i].parentNode.removeChild(toggles[i]);
            }
        }
        var quotes = bodyEl.querySelectorAll('blockquote.sogo-collapsed');
        for (var q = 0; q < quotes.length; q++) {
            quotes[q].classList.remove('sogo-collapsed');
        }
    }

    function armQuoteExpandOnSend(editor) {
        var bodyEl = editor.getBody();
        if (!bodyEl || bodyEl.getAttribute('data-sogo-send-armed') === '1') {
            return;
        }
        bodyEl.setAttribute('data-sogo-send-armed', '1');
        var form = document.querySelector('form');
        if (form && form.addEventListener) {
            form.addEventListener('submit', function () {
                expandQuotesForSend(editor.getBody());
                try { editor.save(); } catch (e) { }
            });
        }
    }

    function makeEmptyEditorParagraph(editor, cls) {
        var p = editor.dom.create('p', cls ? { 'class': cls } : {});
        p.innerHTML = '<br data-mce-bogus="1">';
        return p;
    }

    function isNodeEmptyLine(node) {
        if (!node) {
            return false;
        }
        if (node.nodeType === 3) {
            return !node.nodeValue || !node.nodeValue.replace(/\u00a0|\s+/g, '');
        }
        if (node.nodeName === 'BR') {
            return true;
        }
        if (node.nodeName === 'P' || node.nodeName === 'DIV') {
            if (node.querySelector('img, table, blockquote, hr, iframe')) {
                return false;
            }
            return !(node.textContent || '').replace(/\u00a0|\s+/g, '');
        }
        return false;
    }

    function ensureReplyLeadingLines(editor, bodyEl, count) {
        while (bodyEl.firstChild && isNodeEmptyLine(bodyEl.firstChild)) {
            bodyEl.removeChild(bodyEl.firstChild);
        }
        var anchor = bodyEl.firstChild;
        for (var idx = 0; idx < count; idx++) {
            var cls = idx === 0 ? 'sogo-reply-start' : 'sogo-reply-spacer';
            var line = makeEmptyEditorParagraph(editor, cls);
            if (anchor) {
                bodyEl.insertBefore(line, anchor);
            } else {
                bodyEl.appendChild(line);
            }
        }
        return bodyEl.querySelector('.sogo-reply-start') || bodyEl.firstChild;
    }

    function beautifyComposeQuote() {
        var tm = window.tinymce;
        var editor = tm && tm.get ? tm.get('composebody') : null;
        if (!editor || !editor.initialized || !editor.getBody) {
            return false;
        }
        var bodyEl = editor.getBody();
        if (!bodyEl) {
            return false;
        }
        if (bodyEl.getAttribute('data-sogo-quote') === '1') {
            armQuoteExpandOnSend(editor);
            return true;
        }

        var intro = bodyEl.querySelector('#reply-intro, .sogo-reply-intro');
        var quotes = bodyEl.querySelectorAll('blockquote');
        var pre = bodyEl.querySelector('div.pre');
        var bodyText = (bodyEl.textContent || '').trim();
        var isForwardHtml = !intro && !quotes.length && !pre && /-{4,}/.test(bodyText);

        if (!intro && !quotes.length && !pre && !isForwardHtml) {
            bodyEl.setAttribute('data-sogo-quote', '1');
            armQuoteExpandOnSend(editor);
            return true;
        }

        if (pre && !quotes.length) {
            var chunks = pre.innerHTML.replace(/\r/g, '').split(/<br\s*\/?>/i);
            var introText = '';
            var quoteLines = [];
            var i;
            for (i = 0; i < chunks.length; i++) {
                var decoded = decodeEntities(chunks[i]).replace(/^\s+|\s+$/g, '');
                if (!decoded) {
                    continue;
                }
                var m = decoded.match(/^(>+)\s?(.*)$/);
                if (m) {
                    quoteLines.push(m[2]);
                } else if (!quoteLines.length) {
                    introText += (introText ? ' ' : '') + decoded;
                } else {
                    quoteLines.push(decoded);
                }
            }

            if (quoteLines.length) {
                var html = '';
                if (introText) {
                    var label = /[:：]$/.test(introText) ? introText : (introText + ':');
                    html += '<p class="sogo-reply-intro">' + escapeHtml(label) + '</p>';
                }
                html += '<blockquote class="sogo-quote">';
                for (i = 0; i < quoteLines.length; i++) {
                    html += '<p>' + (quoteLines[i] ? escapeHtml(quoteLines[i]) : '<br>') + '</p>';
                }
                html += '</blockquote>';

                var wrap = editor.dom.create('div');
                wrap.innerHTML = html;
                pre.parentNode.insertBefore(wrap, pre);
                pre.parentNode.removeChild(pre);
                while (wrap.firstChild) {
                    wrap.parentNode.insertBefore(wrap.firstChild, wrap);
                }
                wrap.parentNode.removeChild(wrap);
            }
        } else {
            if (intro) {
                intro.classList.add('sogo-reply-intro');
            }
            for (var q = 0; q < quotes.length; q++) {
                quotes[q].classList.add('sogo-quote');
            }
        }

        var firstLine = ensureReplyLeadingLines(editor, bodyEl, 2);

        var built = bodyEl.querySelectorAll('blockquote');
        for (var b = 0; b < built.length; b++) {
            collapseLongQuote(editor, built[b]);
        }

        bodyEl.setAttribute('data-sogo-quote', '1');
        armQuoteExpandOnSend(editor);
        if (firstLine && editor.selection) {
            editor.selection.setCursorLocation(firstLine, 0);
            editor.focus();
        }
        return true;
    }

    function enhanceSatekLogin() {
        var card = document.querySelector('.satek-login-card');
        if (!card) {
            return;
        }

        var form = document.getElementById('login-form');
        var pane = card.querySelector('.satek-login-pane');
        if (!form || !pane) {
            return;
        }

        var syncLoginFields = function () {
            var isReset = form.classList.contains('satek-reset-form')
                || (window.rcmail && window.rcmail.env && window.rcmail.env.satek_reset_title);
            pane.classList.toggle('is-reset-mode', !!isReset);
            if (isReset) {
                return;
            }

            var userInput = document.getElementById('rcmloginuser');
            if (userInput) {
                var emailLabel = card.getAttribute('data-email-label') || 'Email';
                var userLabel = form.querySelector('label[for="rcmloginuser"]');
                if (userLabel) {
                    userLabel.textContent = emailLabel;
                    if (userLabel.parentElement) {
                        userLabel.parentElement.style.display = '';
                    }
                }
                userInput.setAttribute('placeholder', 'name@example.com');
            }

            var hostLabel = form.querySelector('label[for="rcmloginhost"]');
            if (hostLabel && hostLabel.parentElement) {
                hostLabel.parentElement.style.display = '';
            }

            var pwdInput = document.getElementById('rcmloginpwd');
            if (pwdInput) {
                var pwdLabel = form.querySelector('label[for="rcmloginpwd"]');
                if (pwdLabel && pwdLabel.parentElement) {
                    pwdLabel.parentElement.style.display = '';
                }
                pwdInput.setAttribute('placeholder', '••••••••');

                var group = pwdInput.closest('.input-group');
                if (group && !group.querySelector('.satek-pwd-toggle')) {
                    var showTitle = card.getAttribute('data-pwd-show') || 'Show password';
                    var hideTitle = card.getAttribute('data-pwd-hide') || 'Hide password';
                    var btn = document.createElement('button');
                    btn.type = 'button';
                    btn.className = 'satek-pwd-toggle';
                    btn.setAttribute('title', showTitle);
                    btn.setAttribute('aria-label', showTitle);
                    btn.setAttribute('aria-pressed', 'false');
                    btn.addEventListener('click', function () {
                        var visible = pwdInput.type === 'password';
                        pwdInput.type = visible ? 'text' : 'password';
                        btn.classList.toggle('is-visible', visible);
                        btn.setAttribute('aria-pressed', visible ? 'true' : 'false');
                        btn.setAttribute('title', visible ? hideTitle : showTitle);
                        btn.setAttribute('aria-label', visible ? hideTitle : showTitle);
                    });
                    group.appendChild(btn);
                }
            }
        };

        syncLoginFields();
        if (window.rcmail && typeof window.rcmail.addEventListener === 'function' && !form.dataset.satekHooked) {
            form.dataset.satekHooked = '1';
            window.rcmail.addEventListener('init', function () {
                setTimeout(syncLoginFields, 0);
            });
        }
        setTimeout(syncLoginFields, 60);
    }

    function gmailWorkspaceLabels() {
        var lang = (document.documentElement.getAttribute('lang') || navigator.language || 'vi').toLowerCase();
        if (lang.indexOf('vi') === 0) {
            return {
                backToList: 'Quay lại danh sách',
                selectedPrefix: 'Đã chọn',
                selectAll: 'Chọn tất cả',
                deselect: 'Bỏ chọn',
                del: 'Xóa',
                archive: 'Lưu trữ',
                junk: 'Báo spam',
                markRead: 'Đánh dấu đã đọc',
                markUnread: 'Đánh dấu chưa đọc',
                more: 'Thêm thao tác'
            };
        }
        return {
            backToList: 'Back to list',
            selectedPrefix: 'Selected',
            selectAll: 'Select all',
            deselect: 'Deselect',
            del: 'Delete',
            archive: 'Archive',
            junk: 'Mark as spam',
            markRead: 'Mark as read',
            markUnread: 'Mark as unread',
            more: 'More actions'
        };
    }

    function initGmailWorkspace(body) {
        if (!body || !body.classList.contains('task-mail') || !body.classList.contains('action-none')) {
            return;
        }
        if (window.location.search.indexOf('_extwin=1') !== -1 || body.dataset.sogoGmailWorkspaceInit) {
            return;
        }
        body.dataset.sogoGmailWorkspaceInit = '1';

        var labels = gmailWorkspaceLabels();
        var rc = window.rcmail;

        // 1. Single-Owner Reading Stage controller (List Stage <-> Full-Width Reading Stage)
        function syncStageState(isReading) {
            var next = !!isReading;
            body.classList.toggle('sogo-stage-reading', next);
            if (typeof syncBatchSelectionBar === 'function') {
                syncBatchSelectionBar();
            }
        }

        function returnToListStage() {
            if (!rc) {
                syncStageState(false);
                return;
            }
            if (rc.preview_timer) {
                clearTimeout(rc.preview_timer);
                rc.preview_timer = null;
            }
            if (typeof rc.show_contentframe === 'function') {
                rc.show_contentframe(false);
            } else {
                syncStageState(false);
            }
            if (rc.message_list && typeof rc.message_list.clear_selection === 'function') {
                rc.message_list.clear_selection();
                syncBatchSelectionBar();
            }
            if (rc.message_list && typeof rc.message_list.focus === 'function') {
                setTimeout(function () {
                    try { rc.message_list.focus(); } catch (e) { /* ignore */ }
                }, 20);
            }
        }

        // Expose stage helper safely so nested reading iframe Esc handler delegates directly
        window.__satekReturnToMailList = returnToListStage;

        if (rc && !rc._sogoStageWrapped && typeof rc.show_contentframe === 'function') {
            rc._sogoStageWrapped = true;
            var origShowContentFrame = rc.show_contentframe;
            rc.show_contentframe = function (show) {
                var ret = origShowContentFrame.apply(this, arguments);
                syncStageState(!!show);
                return ret;
            };
        }

        function suppressPreviewBriefly(ms) {
            window.__satekSuppressPreviewUntil = Date.now() + (ms || 700);
            if (rc && rc.preview_timer) {
                clearTimeout(rc.preview_timer);
                rc.preview_timer = null;
            }
        }

        function wrapPreviewGuard() {
            rc = window.rcmail;
            if (!rc) {
                return;
            }
            if (!rc._sogoPreviewGuarded && typeof rc.msglist_get_preview === 'function') {
                rc._sogoPreviewGuarded = true;
                var origGetPreview = rc.msglist_get_preview;
                rc.msglist_get_preview = function () {
                    var selLen = (this.message_list && this.message_list.selection) ? this.message_list.selection.length : 0;
                    if (Date.now() < (window.__satekSuppressPreviewUntil || 0) || selLen > 1) {
                        return false;
                    }
                    return origGetPreview.apply(this, arguments);
                };
            }
            if (!rc._sogoStageWrapped && typeof rc.show_contentframe === 'function') {
                rc._sogoStageWrapped = true;
                var origSCF = rc.show_contentframe;
                rc.show_contentframe = function (show) {
                    var ret = origSCF.apply(this, arguments);
                    syncStageState(!!show);
                    return ret;
                };
            }
        }
        wrapPreviewGuard();

        // Sync stage from #messagecontframe loads (prevents stale reading state if frame blanks/navigates)
        var contentFrame = document.getElementById('messagecontframe');
        if (contentFrame && !contentFrame.dataset.sogoLoadBound) {
            contentFrame.dataset.sogoLoadBound = '1';
            contentFrame.addEventListener('load', function () {
                try {
                    var href = contentFrame.contentWindow && contentFrame.contentWindow.location
                        ? String(contentFrame.contentWindow.location.href || '')
                        : '';
                    var active = href.indexOf('_action=preview') !== -1 || href.indexOf('_action=show') !== -1;
                    syncStageState(active);
                } catch (e) { /* cross-origin ignore */ }
            });
        }

        // 2. Desktop & Mobile Back-to-List button in #layout-content > .header
        var backBtn = document.querySelector('#layout-content > .header > a.back-list-button');
        if (backBtn) {
            backBtn.setAttribute('title', labels.backToList);
            backBtn.setAttribute('aria-label', labels.backToList);
            var innerSpan = backBtn.querySelector('span.inner');
            if (innerSpan) {
                innerSpan.textContent = labels.backToList;
            }
            backBtn.addEventListener('click', function (e) {
                if (window.innerWidth > 768) {
                    e.preventDefault();
                    e.stopPropagation();
                    returnToListStage();
                }
            });
        }

        // Escape key on Reading Stage exits back to List Stage without page reload
        document.addEventListener('keydown', function (e) {
            if (e.key !== 'Escape' || !body.classList.contains('sogo-stage-reading')) {
                return;
            }
            var active = document.activeElement;
            if (active && (active.matches('input, textarea, select') || active.isContentEditable)) {
                return;
            }
            var openOverlays = document.querySelectorAll('.popupmenu.show, .popupmenu:not(.hidden), .ui-dialog, .popover');
            for (var oi = 0; oi < openOverlays.length; oi++) {
                if (openOverlays[oi].offsetParent !== null) {
                    return;
                }
            }
            e.preventDefault();
            returnToListStage();
        });

        // 3. Permanent Non-Navigation Click Guard on #messagelist (checkboxes, stars, thread arrows, hover menu)
        var msgTable = document.getElementById('messagelist');
        var listScroller = msgTable ? msgTable.closest('.scroller, #layout-list') : null;
        if (msgTable && !msgTable.dataset.sogoClickGuardBound) {
            msgTable.dataset.sogoClickGuardBound = '1';

            var guardNonNavEvent = function (e) {
                wrapPreviewGuard();
                var target = e.target;
                if (!target || !target.closest) {
                    return;
                }
                var hoverMenu = target.closest('.listing-hover-menu');
                var selCell = target.closest('td.selection');
                var flagCell = target.closest('td.flags');
                var thrCell = target.closest('td.threads');

                if (hoverMenu) {
                    suppressPreviewBriefly(750);
                    return;
                }

                if (selCell) {
                    suppressPreviewBriefly(750);
                    if (rc && rc.message_list) {
                        rc.message_list.multi_selecting = true;
                        setTimeout(function () {
                            if (rc && rc.message_list) {
                                rc.message_list.multi_selecting = false;
                            }
                        }, 0);
                    }
                    return;
                }

                if (flagCell) {
                    suppressPreviewBriefly(750);
                    var directFlag = target.closest('span.flagged, span.unflagged');
                    // Block list.js mousedown/mouseup row selection across the entire flag cell so clicking Star never opens Reading View
                    if (e.type === 'mousedown' || e.type === 'mouseup' || e.type === 'touchend') {
                        e.stopPropagation();
                    } else if (e.type === 'click' && !directFlag) {
                        e.preventDefault();
                        e.stopPropagation();
                        var fl = flagCell.querySelector('span.flagged, span.unflagged');
                        if (fl) {
                            fl.click();
                        }
                    }
                    return;
                }

                if (thrCell) {
                    suppressPreviewBriefly(600);
                    var expando = target.closest('[id^="rcmexpando"]');
                    if (!expando && (e.type === 'mousedown' || e.type === 'mouseup' || e.type === 'click')) {
                        e.stopPropagation();
                    }
                    return;
                }

                // Normal row click outside controls -> clear suppression immediately so 1-click opens email cleanly
                if (e.type === 'mousedown' || e.type === 'mouseup' || e.type === 'click') {
                    window.__satekSuppressPreviewUntil = 0;
                    if (rc && rc.message_list) {
                        rc.message_list.multi_selecting = false;
                    }
                }
            };

            ['mousedown', 'mouseup', 'click', 'change', 'touchend'].forEach(function (evName) {
                msgTable.addEventListener(evName, guardNonNavEvent, true);
            });
            if (listScroller && listScroller !== msgTable) {
                ['mousedown', 'click'].forEach(function (evName) {
                    listScroller.addEventListener(evName, function (e) {
                        if (e.target && e.target.closest && e.target.closest('.listing-hover-menu')) {
                            suppressPreviewBriefly(750);
                        }
                    }, true);
                });
            }
        }

        // 4. Gmail Contextual Batch Action Bar inside #layout-list > .header
        var listHeader = document.querySelector('#layout-list > .header');
        var masterCheck = null;
        var batchCountEl = null;
        var batchArchiveBtn = null;
        var batchJunkBtn = null;

        function hasToolbarButton(selector) {
            return !!document.querySelector('#layout-content > .header > ul#toolbar-menu ' + selector);
        }

        function triggerToolbarCommand(cmd, prop, fallbackSelector) {
            if (rc && typeof rc.command === 'function' && rc.commands && rc.commands[cmd]) {
                rc.command(cmd, prop);
                return;
            }
            if (fallbackSelector) {
                var btn = document.querySelector('#layout-content > .header > ul#toolbar-menu ' + fallbackSelector);
                if (btn && !btn.classList.contains('disabled')) {
                    btn.click();
                }
            }
        }

        function runBatchSelectToggle(selectAll) {
            suppressPreviewBriefly(750);
            if (rc && rc.message_list) {
                rc.message_list.multi_selecting = true;
                setTimeout(function () {
                    if (rc && rc.message_list) {
                        rc.message_list.multi_selecting = false;
                    }
                }, 0);
            }
            if (rc && typeof rc.command === 'function') {
                rc.command(selectAll ? 'select-all' : 'select-none', selectAll ? 'page' : undefined);
            }
            syncBatchSelectionBar();
        }

        if (listHeader && !listHeader.querySelector('.sogo-list-batch-bar')) {
            var batchBar = document.createElement('div');
            batchBar.className = 'sogo-list-batch-bar';
            batchBar.innerHTML =
                '<label class="sogo-batch-master-wrap" title="' + escapeHtml(labels.selectAll) + '">' +
                    '<input type="checkbox" class="sogo-batch-master" aria-label="' + escapeHtml(labels.selectAll) + '">' +
                '</label>' +
                '<div class="sogo-batch-actions">' +
                    '<span class="sogo-batch-count"></span>' +
                    '<button type="button" class="sogo-batch-btn is-delete" data-batch="delete" title="' + escapeHtml(labels.del) + '" aria-label="' + escapeHtml(labels.del) + '"></button>' +
                    '<button type="button" class="sogo-batch-btn is-archive" data-batch="archive" title="' + escapeHtml(labels.archive) + '" aria-label="' + escapeHtml(labels.archive) + '"></button>' +
                    '<button type="button" class="sogo-batch-btn is-junk" data-batch="junk" title="' + escapeHtml(labels.junk) + '" aria-label="' + escapeHtml(labels.junk) + '"></button>' +
                    '<button type="button" class="sogo-batch-btn is-markread" data-batch="mark-read" title="' + escapeHtml(labels.markRead) + '" aria-label="' + escapeHtml(labels.markRead) + '"></button>' +
                    '<button type="button" class="sogo-batch-btn is-markunread" data-batch="mark-unread" title="' + escapeHtml(labels.markUnread) + '" aria-label="' + escapeHtml(labels.markUnread) + '"></button>' +
                    '<button type="button" class="sogo-batch-btn is-more" data-batch="more" data-popup="message-menu" data-popup-pos="bottom" title="' + escapeHtml(labels.more) + '" aria-label="' + escapeHtml(labels.more) + '"></button>' +
                    '<button type="button" class="sogo-batch-btn is-clear" data-batch="clear" title="' + escapeHtml(labels.deselect) + '" aria-label="' + escapeHtml(labels.deselect) + '"></button>' +
                '</div>';

            var backSidebarBtn = listHeader.querySelector('a.back-sidebar-button');
            if (backSidebarBtn && backSidebarBtn.nextSibling) {
                listHeader.insertBefore(batchBar, backSidebarBtn.nextSibling);
            } else {
                listHeader.insertBefore(batchBar, listHeader.firstChild);
            }

            masterCheck = batchBar.querySelector('.sogo-batch-master');
            batchCountEl = batchBar.querySelector('.sogo-batch-count');
            batchArchiveBtn = batchBar.querySelector('[data-batch="archive"]');
            batchJunkBtn = batchBar.querySelector('[data-batch="junk"]');
            var batchMoreBtn = batchBar.querySelector('[data-batch="more"]');
            if (batchMoreBtn && window.UI && typeof window.UI.popup_init === 'function' && document.getElementById('message-menu')) {
                window.UI.popup_init(batchMoreBtn);
            }

            masterCheck.addEventListener('change', function () {
                runBatchSelectToggle(!!masterCheck.checked);
            });

            batchBar.addEventListener('click', function (e) {
                var btn = e.target && e.target.closest ? e.target.closest('[data-batch]') : null;
                if (!btn) {
                    return;
                }
                var act = btn.getAttribute('data-batch');
                if (act === 'more') {
                    return; // Handled directly by UI.popup_init popover on data-popup="message-menu"
                }
                e.preventDefault();
                e.stopPropagation();
                if (act === 'delete') {
                    triggerToolbarCommand('delete', undefined, 'a.delete');
                } else if (act === 'archive') {
                    var archBtn = document.querySelector('#layout-content > .header > ul#toolbar-menu a.archive');
                    if (archBtn && !archBtn.classList.contains('disabled')) {
                        archBtn.click();
                    } else {
                        triggerToolbarCommand('plugin.archive', undefined, 'a.archive');
                    }
                } else if (act === 'junk') {
                    var junkBtn = document.querySelector('#layout-content > .header > ul#toolbar-menu a.junk');
                    if (junkBtn && !junkBtn.classList.contains('disabled')) {
                        junkBtn.click();
                    } else {
                        triggerToolbarCommand('markasjunk', undefined, 'a.junk');
                    }
                } else if (act === 'mark-read') {
                    triggerToolbarCommand('mark', 'read', 'a.read');
                } else if (act === 'mark-unread') {
                    triggerToolbarCommand('mark', 'unread', 'a.unread');
                } else if (act === 'clear') {
                    runBatchSelectToggle(false);
                }
            });
        }

        function syncBatchSelectionBar() {
            rc = window.rcmail;
            var ml = rc && rc.message_list ? rc.message_list : null;
            var selCount = (ml && Array.isArray(ml.selection)) ? ml.selection.length : 0;
            var totalRows = (ml && typeof ml.rowcount === 'number') ? ml.rowcount : 0;
            var readingActive = body.classList.contains('sogo-stage-reading');

            body.classList.toggle('sogo-list-has-selection', selCount > 0 && !readingActive);
            if (batchCountEl) {
                batchCountEl.textContent = selCount > 0 ? (labels.selectedPrefix + ' ' + selCount) : '';
            }
            if (masterCheck) {
                masterCheck.disabled = (totalRows === 0);
                masterCheck.checked = (totalRows > 0 && selCount >= totalRows);
                masterCheck.indeterminate = (selCount > 0 && selCount < totalRows);
            }
            if (batchArchiveBtn) {
                batchArchiveBtn.style.display = hasToolbarButton('a.archive') ? '' : 'none';
            }
            if (batchJunkBtn) {
                batchJunkBtn.style.display = hasToolbarButton('a.junk') ? '' : 'none';
            }
        }

        // Guard select-all dropdown menu so selecting all on a 1-row folder stays on List Stage
        var listSelectMenu = document.getElementById('listselect-menu');
        if (listSelectMenu && !listSelectMenu.dataset.sogoGuarded) {
            listSelectMenu.dataset.sogoGuarded = '1';
            listSelectMenu.addEventListener('click', function () {
                suppressPreviewBriefly(750);
                if (rc && rc.message_list) {
                    rc.message_list.multi_selecting = true;
                    setTimeout(function () {
                        if (rc && rc.message_list) {
                            rc.message_list.multi_selecting = false;
                        }
                        syncBatchSelectionBar();
                    }, 0);
                }
            }, true);
        }

        function syncSearchBarPlacement() {
            var listEl = document.getElementById('layout-list');
            var hdr = listEl ? listEl.querySelector(':scope > .header') : null;
            var sbar = listEl ? listEl.querySelector('.searchbar') : null;
            if (!listEl || !hdr || !sbar) {
                return;
            }
            if (window.innerWidth >= 769) {
                if (sbar.parentElement !== hdr) {
                    var rightToolbar = hdr.querySelector('ul#toolbar-list-menu, div.toolbar.menu, a.refresh');
                    if (rightToolbar) {
                        hdr.insertBefore(sbar, rightToolbar);
                    } else {
                        hdr.appendChild(sbar);
                    }
                }
            } else if (sbar.parentElement === hdr) {
                hdr.insertAdjacentElement('afterend', sbar);
            }
        }

        function bindListListeners() {
            rc = window.rcmail;
            wrapPreviewGuard();
            if (rc && rc.message_list && !rc.message_list._sogoSelBound && typeof rc.message_list.addEventListener === 'function') {
                rc.message_list._sogoSelBound = true;
                rc.message_list.addEventListener('select', syncBatchSelectionBar);
            }
            syncSearchBarPlacement();
            syncBatchSelectionBar();
        }

        window.addEventListener('resize', syncSearchBarPlacement);

        if (rc && typeof rc.addEventListener === 'function') {
            rc.addEventListener('init', bindListListeners);
            rc.addEventListener('listupdate', function () {
                bindListListeners();
                if (!rc.preview_id) {
                    syncStageState(false);
                }
            });
            rc.addEventListener('selectfolder', function () {
                syncStageState(false);
                setTimeout(syncBatchSelectionBar, 0);
            });
        }
        bindListListeners();
    }

    function initSogoSkin() {
        patchThreadList();
        var html = document.documentElement;
        var body = document.body;

        if (!body) {
            return;
        }
        if (html.classList.contains('iframe')) {
            // Allow Escape inside #messagecontframe to exit Full Reading Stage smoothly
            document.addEventListener('keydown', function (e) {
                if (e.key !== 'Escape') {
                    return;
                }
                var active = document.activeElement;
                if (active && (active.matches('input, textarea, select') || active.isContentEditable)) {
                    return;
                }
                if (document.querySelector('.satek-cv-more-menu, .satek-cv-composer')) {
                    return;
                }
                try {
                    if (window.parent && window.parent !== window && typeof window.parent.__satekReturnToMailList === 'function') {
                        e.preventDefault();
                        window.parent.__satekReturnToMailList();
                    }
                } catch (err) { /* ignore cross-origin */ }
            });
            return;
        }
        if (body.classList.contains('task-login')) {
            enhanceSatekLogin();
            return;
        }

        initGmailWorkspace(body);

        var layoutMenu = document.getElementById('layout-menu');
        var sidebar = document.querySelector('#layout-sidebar:not(.sidebar-right)');

        // 1. Unified sidebar header + date block in topbar (#layout-menu)
        // - Mail: disabled Mail icon button top-left + account email below
        // - Contacts/Settings: compact topbar-aligned Mail return button (no section title/avatar clutter)
        var sideTitle = document.querySelector('#layout-sidebar:not(.sidebar-right) > .header .header-title');
        if (sideTitle) {
            var sidebarHdr = sideTitle.parentElement;
            var isMailTask = body.classList.contains('task-mail') || sideTitle.classList.contains('username');
            if (sideTitle.classList.contains('username') && !sideTitle.querySelector('.sogo-username-text')) {
                var fullTitle = sideTitle.textContent.trim();
                sideTitle.setAttribute('title', fullTitle);
                sideTitle.innerHTML = '';
                var uIcon = document.createElement('span');
                uIcon.className = 'sogo-username-icon';
                uIcon.setAttribute('aria-hidden', 'true');
                var uText = document.createElement('span');
                uText.className = 'sogo-username-text';
                uText.setAttribute('title', fullTitle);
                var atIdx = fullTitle.indexOf('@');
                if (atIdx > 0) {
                    uText.appendChild(document.createTextNode(fullTitle.slice(0, atIdx)));
                    uText.appendChild(document.createElement('wbr'));
                    uText.appendChild(document.createTextNode(fullTitle.slice(atIdx)));
                } else {
                    uText.textContent = fullTitle;
                }
                sideTitle.appendChild(uIcon);
                sideTitle.appendChild(uText);
            }
            if (sidebarHdr) {
                sidebarHdr.classList.add(isMailTask ? 'sogo-has-usercard' : 'sogo-compact-nav');
                if (!sidebarHdr.querySelector('.sogo-sidebar-mail-btn')) {
                    var mailBtn = document.createElement('a');
                    var mailLabel = inboxShortcutLabel();
                    mailBtn.className = 'sogo-sidebar-mail-btn' + (isMailTask ? ' is-disabled' : '');
                    mailBtn.href = '?_task=mail&_mbox=INBOX';
                    mailBtn.setAttribute('title', mailLabel);
                    mailBtn.setAttribute('aria-label', mailLabel);
                    if (isMailTask) {
                        mailBtn.setAttribute('aria-disabled', 'true');
                        mailBtn.setAttribute('tabindex', '-1');
                        mailBtn.addEventListener('click', function (e) {
                            e.preventDefault();
                        });
                    } else {
                        var mailText = document.createElement('span');
                        mailText.className = 'sogo-mail-btn-label';
                        mailText.textContent = mailLabel;
                        mailBtn.appendChild(mailText);
                    }
                    sidebarHdr.insertBefore(mailBtn, sidebarHdr.firstChild);
                }
            }
        }
        if (layoutMenu && !layoutMenu.querySelector('.sogo-topbar-date')) {
            var isComposeView = body.classList.contains('task-mail') && body.classList.contains('action-compose');
            var userBadge = document.createElement('a');
            if (isComposeView) {
                var backInboxLabel = inboxShortcutLabel();
                userBadge.className = 'sogo-topbar-user sogo-topbar-back-inbox';
                userBadge.href = '?_task=mail&_mbox=INBOX';
                userBadge.setAttribute('title', backInboxLabel);
                userBadge.setAttribute('aria-label', backInboxLabel);
                userBadge.setAttribute('role', 'button');
                var backLabelSpan = document.createElement('span');
                backLabelSpan.className = 'sogo-mail-btn-label';
                backLabelSpan.textContent = backInboxLabel;
                userBadge.appendChild(backLabelSpan);
            } else {
                userBadge.className = 'sogo-topbar-user';
                userBadge.href = '?_task=settings';
                userBadge.setAttribute('title', settingsShortcutLabel());
                userBadge.setAttribute('aria-label', settingsShortcutLabel());
            }

            var now = new Date();
            var lang = (html.getAttribute('lang') || navigator.language || 'vi').toLowerCase();
            var locale = lang.indexOf('vi') === 0 ? 'vi-VN' : lang;
            var weekday = '';
            var monthYear = '';

            try {
                weekday = new Intl.DateTimeFormat(locale, { weekday: 'long' }).format(now);
                monthYear = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' }).format(now);
                weekday = weekday.charAt(0).toUpperCase() + weekday.slice(1);
                monthYear = monthYear.charAt(0).toUpperCase() + monthYear.slice(1);
            } catch (e) {
                weekday = now.toDateString().slice(0, 3);
                monthYear = (now.getMonth() + 1) + '/' + now.getFullYear();
            }

            var dateEl = document.createElement('div');
            dateEl.className = 'sogo-topbar-date';
            dateEl.setAttribute('aria-hidden', 'true');
            dateEl.innerHTML =
                '<div class="sogo-date-day"></div>' +
                '<div class="sogo-date-meta">' +
                    '<span class="sogo-date-weekday"></span>' +
                    '<span class="sogo-date-monthyear"></span>' +
                '</div>';

            dateEl.querySelector('.sogo-date-day').textContent = String(now.getDate());
            dateEl.querySelector('.sogo-date-weekday').textContent = weekday;
            dateEl.querySelector('.sogo-date-monthyear').textContent = monthYear;

            var popHeader = layoutMenu.querySelector('.popover-header');
            var insertBeforeNode = popHeader ? popHeader.nextSibling : layoutMenu.firstChild;
            layoutMenu.insertBefore(userBadge, insertBeforeNode);
            layoutMenu.insertBefore(dateEl, insertBeforeNode);
        }

        // 2. Docked SOGo teal sidebar card (>= 1201px when #layout-sidebar is on the left)
        if (sidebar && !body.classList.contains('action-compose')) {
            body.classList.add('sogo-docked-sidebar');

            var sidebarHeader = sidebar.querySelector(':scope > .header');
            if (sidebarHeader && !sidebarHeader.querySelector('.sogo-sidebar-settings')) {
                var settingsLink = document.createElement('a');
                settingsLink.className = 'button icon sogo-sidebar-settings';
                settingsLink.href = '?_task=settings';
                settingsLink.setAttribute('title', settingsShortcutLabel());
                settingsLink.setAttribute('aria-label', settingsShortcutLabel());
                sidebarHeader.appendChild(settingsLink);
            }

            var syncTopbarOffset = function () {
                if (!layoutMenu) {
                    return;
                }
                if (window.innerWidth >= 1201 && sidebar.offsetWidth > 0) {
                    layoutMenu.style.setProperty('padding-left', (sidebar.offsetWidth + 16) + 'px', 'important');
                } else {
                    layoutMenu.style.removeProperty('padding-left');
                }
            };

            syncTopbarOffset();
            window.addEventListener('resize', syncTopbarOffset);
            if (typeof ResizeObserver === 'function') {
                new ResizeObserver(syncTopbarOffset).observe(sidebar);
            }
        }

        // 3. Green circular Compose FAB inside #layout-list (desktop mail view only, no duplicate)
        var layoutList = document.getElementById('layout-list');
        var isMailList = body.classList.contains('task-mail') && body.classList.contains('action-none');

        if (isMailList && layoutList && !layoutList.querySelector('.sogo-fab-compose')) {
            var origCompose = document.querySelector('#taskmenu a.compose');
            var label = (origCompose && (origCompose.getAttribute('title') || origCompose.textContent.trim())) || 'Compose';

            var fab = document.createElement('a');
            fab.href = '#compose';
            fab.className = 'sogo-fab-compose';
            fab.setAttribute('title', label);
            fab.setAttribute('aria-label', label);
            fab.setAttribute('role', 'button');
            fab.addEventListener('click', function (e) {
                e.preventDefault();
                if (window.rcmail && typeof window.rcmail.command === 'function') {
                    window.rcmail.command('compose', '', this, e);
                } else if (origCompose) {
                    origCompose.click();
                }
            });

            layoutList.appendChild(fab);
            body.classList.add('sogo-has-fab');
        }

        // 3b. Quick Inbox FAB on right corner (Compose, Contacts, Settings, non-INBOX folders)
        if (window.location.search.indexOf('_extwin=1') === -1 && !document.querySelector('.sogo-fab-inbox')) {
            var inboxFab = document.createElement('a');
            var inboxLabel = inboxShortcutLabel();
            inboxFab.href = '?_task=mail&_mbox=INBOX';
            inboxFab.className = 'sogo-fab-inbox';
            inboxFab.setAttribute('title', inboxLabel);
            inboxFab.setAttribute('aria-label', inboxLabel);
            inboxFab.setAttribute('role', 'button');

            var syncInboxFabVisibility = function () {
                var onMailList = body.classList.contains('task-mail') && body.classList.contains('action-none');
                var mbox = window.rcmail && window.rcmail.env ? window.rcmail.env.mailbox : null;
                var inInbox = false;
                if (onMailList) {
                    if (mbox) {
                        inInbox = (mbox === 'INBOX');
                    } else {
                        var qs = window.location.search;
                        inInbox = qs.indexOf('_mbox=') === -1 || /[?&]_mbox=INBOX(?:&|$)/.test(qs);
                    }
                }
                inboxFab.classList.toggle('sogo-fab-hidden', inInbox);
            };

            syncInboxFabVisibility();
            body.appendChild(inboxFab);

            if (window.rcmail && typeof window.rcmail.addEventListener === 'function') {
                window.rcmail.addEventListener('init', syncInboxFabVisibility);
                window.rcmail.addEventListener('listupdate', syncInboxFabVisibility);
                window.rcmail.addEventListener('selectfolder', syncInboxFabVisibility);
            }
        }

        // 4. Auto-open Rich Text Editor (TinyMCE) on Compose screen (once per load)
        if (body.classList.contains('task-mail') && body.classList.contains('action-compose')) {
            var scheduleQuoteBeautify = function () {
                var tries = 0;
                var waitEditor = function () {
                    if (beautifyComposeQuote() || ++tries > 50) {
                        return;
                    }
                    setTimeout(waitEditor, 80);
                };
                setTimeout(waitEditor, 60);
            };

            var autoEnableRichEditor = function () {
                var textarea = document.getElementById('composebody');
                if (!textarea || textarea.readOnly || textarea.disabled) {
                    return;
                }
                var parent = textarea.parentElement;
                if (!parent) {
                    return;
                }
                if (parent.classList.contains('ishtml')) {
                    scheduleQuoteBeautify();
                    return;
                }
                if (parent.dataset.sogoEditorInit) {
                    return;
                }
                parent.dataset.sogoEditorInit = '1';

                // Skip Roundcube's "switching editor may lose formatting" confirm
                // (auto-enable HTML is a skin default, not a user toggle).
                if (window.rcmail && window.rcmail.env) {
                    window.rcmail.env.editor_warned = true;
                }

                var htmlBtn = parent.querySelector('a.mce-i-html');
                if (htmlBtn) {
                    htmlBtn.click();
                } else if (window.rcmail && typeof window.rcmail.command === 'function') {
                    if (window.rcmail.command('toggle-editor', { id: textarea.id, html: true })) {
                        parent.classList.add('ishtml');
                    }
                }

                scheduleQuoteBeautify();
            };

            if (window.rcmail && typeof window.rcmail.addEventListener === 'function') {
                window.rcmail.addEventListener('init', function () {
                    setTimeout(autoEnableRichEditor, 60);
                });
                window.rcmail.addEventListener('editor-init', scheduleQuoteBeautify);
                window.rcmail.addEventListener('editor-load', scheduleQuoteBeautify);
            }
            setTimeout(autoEnableRichEditor, 180);
        }

        // 5. Keep empty watermark iframe dark-mode class in sync when toggling theme
        if (typeof MutationObserver === 'function') {
            new MutationObserver(function () {
                var dark = html.classList.contains('dark-mode');
                var frames = document.querySelectorAll('#layout-content iframe');
                for (var i = 0; i < frames.length; i++) {
                    try {
                        var doc = frames[i].contentDocument;
                        if (doc && doc.querySelector('.sogo-empty-icon')) {
                            doc.documentElement.classList.toggle('dark-mode', dark);
                        }
                    } catch (e) { }
                }
            }).observe(html, { attributes: true, attributeFilter: ['class'] });
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initSogoSkin);
    } else {
        initSogoSkin();
    }
})();

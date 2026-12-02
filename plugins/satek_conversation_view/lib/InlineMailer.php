<?php

require_once __DIR__ . '/ConversationResolver.php';
require_once __DIR__ . '/MessageRenderer.php';

/**
 * Thin subclass exposing Roundcube's protected compose header recipient resolution
 * without duplicating RFC5321 / Mail-Followup-To / self-reply handling.
 */
class SatekInlineSendmail extends rcmail_sendmail
{
    public function resolveReplyAddresses(rcube_message $message, array $ident, string $mode, string $replyAll = ''): array
    {
        $this->options['message'] = $message;
        $this->data['mode'] = $mode;
        $this->data['reply_all'] = $replyAll;
        $this->data['ident'] = $ident;
        $this->data['from'] = $ident['identity_id'] ?? null;
        $this->data['recipients'] = [];

        $to = (string) $this->compose_header_value('to', $mode);
        $cc = '';
        if ($mode === self::MODE_REPLY && $replyAll !== '') {
            $cc = (string) $this->compose_header_value('cc', $mode);
        }

        return ['to' => $to, 'cc' => $cc];
    }
}

/**
 * Plugin-native inline Reply / Reply-All / Forward backend reusing rcmail_sendmail
 * and Roundcube's $_SESSION['compose_data_*'] + rcube_uploads session store.
 */
class SatekConversationInlineMailer
{
    private const ALLOWED_MODES = ['reply', 'reply-all', 'forward'];

    /** @var rcmail */
    private $rc;

    /** @var callable */
    private $labelFn;

    public function __construct(rcmail $rc, callable $labelFn)
    {
        $this->rc = $rc;
        $this->labelFn = $labelFn;
    }

    public function initSession(string $refMbox, string $refUid, string $mode = 'reply'): array
    {
        $mode = in_array($mode, self::ALLOWED_MODES, true) ? $mode : 'reply';
        $uidClean = preg_replace('/[^0-9]/', '', $refUid);

        if ($refMbox === '' || $uidClean === '') {
            return ['ok' => false, 'error' => $this->label('invalid_params')];
        }

        $storage = $this->rc->get_storage();
        if (!$storage->check_connection()) {
            return ['ok' => false, 'error' => $this->rc->gettext('imaperror') ?: 'IMAP connection failed'];
        }

        $origFolder = $storage->get_folder();
        $composeId = uniqid((string) mt_rand());

        try {
            $storage->set_folder($refMbox);
            $message = new rcube_message($uidClean, $refMbox);
            if (empty($message->headers)) {
                return ['ok' => false, 'error' => $this->rc->gettext('messageopenerror') ?: 'Message not found'];
            }

            $composeMode = ($mode === 'forward')
                ? rcmail_sendmail::MODE_FORWARD
                : rcmail_sendmail::MODE_REPLY;

            $refsRaw = trim((string) ($message->headers->references ?? '') . ' ' . (string) ($message->headers->messageID ?? ''));

            $composeData = [
                'id' => $composeId,
                'mailbox' => $refMbox,
                'mode' => $composeMode,
                'reply_uid' => ($composeMode === rcmail_sendmail::MODE_REPLY && $message->context === null) ? $uidClean : null,
                'reply_all' => ($mode === 'reply-all') ? 'all' : null,
                'forward_uid' => ($composeMode === rcmail_sendmail::MODE_FORWARD) ? $uidClean : null,
                'reply_msgid' => $message->headers->messageID ?? null,
                'references' => $refsRaw !== '' ? $refsRaw : null,
                'param' => [
                    'mbox' => $refMbox,
                    'sent_mbox' => $this->rc->config->get('sent_mbox'),
                    'reply_uid' => ($composeMode === rcmail_sendmail::MODE_REPLY) ? $uidClean : null,
                    'all' => ($mode === 'reply-all') ? 'all' : null,
                    'forward_uid' => ($composeMode === rcmail_sendmail::MODE_FORWARD) ? $uidClean : null,
                ],
            ];

            $_SESSION['compose_data_' . $composeId] = $composeData;
            $composeRef = &$_SESSION['compose_data_' . $composeId];
            rcmail_action_mail_compose::process_compose_params($composeRef);

            if (!empty($composeRef['param']['sent_mbox'])) {
                rcmail_sendmail::check_sent_folder($composeRef['param']['sent_mbox'], true);
            }

            $identities = (array) $this->rc->user->list_identities(null, true);
            $selectedIdent = !empty($identities)
                ? (rcmail_sendmail::identity_select($message, $identities, $composeMode) ?: reset($identities))
                : null;

            $helper = new SatekInlineSendmail($composeRef, []);
            $replyAddrs = $helper->resolveReplyAddresses($message, (array) $selectedIdent, rcmail_sendmail::MODE_REPLY, '');
            $replyAllAddrs = $helper->resolveReplyAddresses($message, (array) $selectedIdent, rcmail_sendmail::MODE_REPLY, 'all');

            $presets = [
                'reply' => [
                    'to' => $replyAddrs['to'],
                    'cc' => '',
                    'subject' => rcmail_sendmail::reply_subject((string) $message->subject),
                ],
                'reply-all' => [
                    'to' => $replyAllAddrs['to'],
                    'cc' => $replyAllAddrs['cc'],
                    'subject' => rcmail_sendmail::reply_subject((string) $message->subject),
                ],
                'forward' => [
                    'to' => '',
                    'cc' => '',
                    'subject' => trim(
                        $this->rc->config->get('forward_prefix', 'Fwd:')
                        . ' '
                        . rcube_utils::remove_subject_prefix((string) $message->subject, 'forward')
                    ),
                ],
            ];

            $topPosting = intval($this->rc->config->get('reply_mode', 1)) > 0;
            $sigBelow = (bool) $this->rc->config->get('sig_below', false);
            $formattedIdentities = $this->formatIdentities($identities, $composeMode, $topPosting && !$sigBelow);

            $replyQuoteHtml = $this->buildQuoteHtml($message, 'reply', $composeId);
            $forwardQuoteHtml = $this->buildQuoteHtml($message, 'forward', $composeId);

            // Persist prepared quotes in session so Send & Popout reuse exact clean quote without huge POSTs
            $composeRef['satek_inline'] = [
                'ref_mbox' => $refMbox,
                'ref_uid' => $uidClean,
                'quote_reply' => $replyQuoteHtml,
                'quote_forward' => $forwardQuoteHtml,
                'identities' => $formattedIdentities,
                'top_posting' => $topPosting,
                'sig_below' => $sigBelow,
            ];

            $attachments = [];
            if ($mode === 'forward') {
                $attachments = $this->attachOriginalFilesForForward($message, $composeId);
            }

            $fromHeaderList = rcube_mime::decode_address_list((string) ($message->headers->from ?? ''), 1, true, $message->headers->charset ?: RCUBE_CHARSET);
            $fromItem = !empty($fromHeaderList) ? reset($fromHeaderList) : [];
            $refSender = trim((string) ($fromItem['name'] ?? ''));
            if ($refSender === '') {
                $refSender = rcube_utils::idn_to_utf8((string) ($fromItem['mailto'] ?? ''));
            }

            $activePreset = $presets[$mode];

            return [
                'ok' => true,
                'compose_id' => $composeId,
                'mode' => $mode,
                'ref_mbox' => $refMbox,
                'ref_uid' => $uidClean,
                'ref_sender' => $refSender,
                'identities' => array_values($formattedIdentities),
                'selected_identity_id' => $selectedIdent ? (string) $selectedIdent['identity_id'] : '',
                'presets' => $presets,
                'to' => $activePreset['to'],
                'cc' => $activePreset['cc'],
                'subject' => $activePreset['subject'],
                'quote_html' => $mode === 'forward' ? $forwardQuoteHtml : $replyQuoteHtml,
                'has_quote' => ($mode === 'forward' ? $forwardQuoteHtml : $replyQuoteHtml) !== '',
                'top_posting' => $topPosting,
                'attachments' => $attachments,
                'max_upload_size' => rcube_utils::max_upload_size(),
                'popout_url' => $this->rc->url([
                    '_task' => 'mail',
                    '_action' => 'compose',
                    '_id' => $composeId,
                    '_mbox' => $refMbox,
                ]),
            ];
        } finally {
            if ($origFolder !== null && $origFolder !== '') {
                $storage->set_folder($origFolder);
            }
        }
    }

    public function switchMode(string $composeId, string $mode): array
    {
        $sessionKey = 'compose_data_' . $composeId;
        if ($composeId === '' || empty($_SESSION[$sessionKey])) {
            return ['ok' => false, 'error' => 'Session expired'];
        }

        $mode = in_array($mode, self::ALLOWED_MODES, true) ? $mode : 'reply';
        $compose = &$_SESSION[$sessionKey];
        $meta = $compose['satek_inline'] ?? null;
        if (!is_array($meta)) {
            return ['ok' => false, 'error' => 'Invalid compose metadata'];
        }

        $composeMode = ($mode === 'forward') ? rcmail_sendmail::MODE_FORWARD : rcmail_sendmail::MODE_REPLY;
        $compose['mode'] = $composeMode;
        $compose['reply_all'] = ($mode === 'reply-all') ? 'all' : null;

        if ($composeMode === rcmail_sendmail::MODE_FORWARD) {
            $compose['reply_uid'] = null;
            $compose['forward_uid'] = $meta['ref_uid'];
            $compose['param']['reply_uid'] = null;
            $compose['param']['all'] = null;
            $compose['param']['forward_uid'] = $meta['ref_uid'];
        } else {
            $compose['reply_uid'] = $meta['ref_uid'];
            $compose['forward_uid'] = null;
            $compose['param']['reply_uid'] = $meta['ref_uid'];
            $compose['param']['all'] = ($mode === 'reply-all') ? 'all' : null;
            $compose['param']['forward_uid'] = null;
        }

        return [
            'ok' => true,
            'mode' => $mode,
            'quote_html' => $mode === 'forward' ? ($meta['quote_forward'] ?? '') : ($meta['quote_reply'] ?? ''),
        ];
    }

    public function preparePopout(string $composeId, array $input): array
    {
        $sessionKey = 'compose_data_' . $composeId;
        if ($composeId === '' || empty($_SESSION[$sessionKey])) {
            return ['ok' => false, 'error' => $this->label('send_session_expired')];
        }

        $compose = &$_SESSION[$sessionKey];
        $mode = in_array($input['mode'] ?? '', self::ALLOWED_MODES, true) ? $input['mode'] : 'reply';
        $this->switchMode($composeId, $mode);

        $fromId = trim((string) ($input['from'] ?? ''));
        $to = trim((string) ($input['to'] ?? ''));
        $cc = trim((string) ($input['cc'] ?? ''));
        $bcc = trim((string) ($input['bcc'] ?? ''));
        $subject = trim((string) ($input['subject'] ?? ''));
        $rawBody = (string) ($input['body'] ?? '');
        $isHtml = !empty($input['is_html']);
        $includeSig = !array_key_exists('include_sig', $input) || !empty($input['include_sig']);
        $sigIdentity = trim((string) ($input['sig_identity'] ?? ''));
        $includeQuote = !empty($input['include_quote']);

        $meta = $compose['satek_inline'] ?? [];
        $fullInnerHtml = $this->assembleInnerHtml($rawBody, $fromId, $mode, $includeQuote, $meta, $isHtml, $includeSig, $sigIdentity);

        $compose['param']['from'] = $fromId;
        $compose['param']['to'] = $to;
        $compose['param']['cc'] = $cc;
        $compose['param']['bcc'] = $bcc;
        if ($mode === 'reply-all' && $cc === '') {
            $compose['reply_all'] = null;
            $compose['param']['all'] = null;
        }
        $compose['param']['subject'] = $subject;
        $compose['param']['body'] = $fullInnerHtml;
        $compose['param']['html'] = true;
        // Signature already assembled into param['body'], prevent duplicate signature in compose page
        $compose['param']['nosig'] = 1;

        $refMbox = (string) ($meta['ref_mbox'] ?? $compose['mailbox'] ?? 'INBOX');

        return [
            'ok' => true,
            'compose_id' => $composeId,
            'popout_url' => $this->rc->url([
                '_task' => 'mail',
                '_action' => 'compose',
                '_id' => $composeId,
                '_mbox' => $refMbox,
            ]),
        ];
    }

    public function uploadAttachment(string $composeId, array $file): array
    {
        $sessionKey = 'compose_data_' . $composeId;
        if ($composeId === '' || empty($_SESSION[$sessionKey])) {
            return ['ok' => false, 'error' => $this->label('send_session_expired')];
        }

        $err = (int) ($file['error'] ?? \UPLOAD_ERR_NO_FILE);
        $tmpPath = (string) ($file['tmp_name'] ?? '');
        $name = (string) ($file['name'] ?? 'attachment');
        $size = (int) ($file['size'] ?? 0);

        if ($err !== \UPLOAD_ERR_OK || $tmpPath === '' || !is_uploaded_file($tmpPath)) {
            if ($err === \UPLOAD_ERR_INI_SIZE || $err === \UPLOAD_ERR_FORM_SIZE) {
                $maxStr = rcmail_action::show_bytes(rcube_utils::max_upload_size());
                return ['ok' => false, 'error' => $this->rc->gettext(['name' => 'filesizeerror', 'vars' => ['size' => $maxStr]])];
            }
            return ['ok' => false, 'error' => $this->rc->gettext('fileuploaderror') ?: 'Upload failed'];
        }

        $mimetype = rcube_mime::file_content_type($tmpPath, $name, (string) ($file['type'] ?? 'application/octet-stream'));

        if ($sizeErr = $this->checkMessageSizeLimit($composeId, $size, $mimetype)) {
            return ['ok' => false, 'error' => $sizeErr];
        }

        $attachment = [
            'path' => $tmpPath,
            'name' => $name,
            'size' => $size,
            'mimetype' => $mimetype,
            'group' => $composeId,
        ];

        if (!$this->rc->insert_uploaded_file($attachment) || empty($attachment['id'])) {
            $msg = !empty($attachment['error']) ? $attachment['error'] : ($this->rc->gettext('fileuploaderror') ?: 'Upload failed');
            return ['ok' => false, 'error' => $msg];
        }

        return [
            'ok' => true,
            'attachment' => $this->formatUploadedChip($attachment),
        ];
    }

    public function deleteAttachment(string $composeId, string $fileId): array
    {
        $sessionKey = 'compose_data_' . $composeId;
        if ($composeId === '' || empty($_SESSION[$sessionKey]) || $fileId === '') {
            return ['ok' => false, 'error' => $this->label('send_session_expired')];
        }

        $cleanId = preg_replace('/^rcmfile/', '', $fileId);
        $existing = $this->rc->get_uploaded_file($cleanId);
        if (empty($existing) || ($existing['group'] ?? '') !== $composeId) {
            return ['ok' => false, 'error' => 'Attachment not found'];
        }

        $deleted = $this->rc->delete_uploaded_file($cleanId);
        return ['ok' => (bool) $deleted];
    }

    public function discardSession(string $composeId): void
    {
        if ($composeId === '') {
            return;
        }
        $this->rc->delete_uploaded_files($composeId);
        if ($this->rc->session) {
            $this->rc->session->remove('compose_data_' . $composeId);
        } else {
            unset($_SESSION['compose_data_' . $composeId]);
        }
    }

    public function sendMessage(string $composeId, array $input): array
    {
        $tStart = microtime(true);
        $sessionKey = 'compose_data_' . $composeId;
        if ($composeId === '' || empty($_SESSION[$sessionKey])) {
            return ['ok' => false, 'status' => 410, 'error' => $this->label('send_session_expired')];
        }

        $COMPOSE = &$_SESSION[$sessionKey];
        $mode = in_array($input['mode'] ?? '', self::ALLOWED_MODES, true) ? $input['mode'] : 'reply';
        $this->switchMode($composeId, $mode);

        $fromVal = trim((string) ($input['from'] ?? ''));
        $toRaw = trim((string) ($input['to'] ?? ''));
        $ccRaw = trim((string) ($input['cc'] ?? ''));
        $bccRaw = trim((string) ($input['bcc'] ?? ''));
        $subjectRaw = trim((string) ($input['subject'] ?? ''));
        $rawBody = (string) ($input['body'] ?? '');
        $isHtml = !empty($input['is_html']);
        $includeSig = !array_key_exists('include_sig', $input) || !empty($input['include_sig']);
        $sigIdentity = trim((string) ($input['sig_identity'] ?? ''));
        $includeQuote = !empty($input['include_quote']);
        $plainForSnippet = $isHtml ? trim((string) $this->rc->html2text($rawBody, ['links' => false])) : $rawBody;

        if ($toRaw === '' && $ccRaw === '' && $bccRaw === '') {
            return ['ok' => false, 'status' => 422, 'field' => 'to', 'error' => $this->label('recipient_required')];
        }

        $meta = $COMPOSE['satek_inline'] ?? [];
        $capturedError = null;
        $capturedField = null;

        $errorHandler = function (...$args) use (&$capturedError, &$capturedField) {
            $errCode = (string) ($args[0] ?? 'sendingfailed');
            $vars = isset($args[2]) && is_array($args[2]) ? $args[2] : null;
            if ($errCode === 'emailformaterror' || $errCode === 'toomanyrecipients') {
                $capturedField = 'to';
            }
            $translated = $this->rc->gettext(['name' => $errCode, 'vars' => $vars]);
            $capturedError = ($translated !== '' && $translated !== $errCode) ? $translated : $errCode;
            return false;
        };

        // Populate expected $_POST entries for rcmail_sendmail::headers_input(), restoring cleanly afterward
        $postKeys = ['_from', '_to', '_cc', '_bcc', '_subject', '_charset', '_message', '_is_html', '_store_target'];
        $backupPost = [];
        foreach ($postKeys as $pk) {
            if (array_key_exists($pk, $_POST)) {
                $backupPost[$pk] = $_POST[$pk];
            }
        }

        $storage = $this->rc->get_storage();
        $origFolder = $storage->get_folder();

        try {
            $_POST['_from'] = $fromVal;
            $_POST['_to'] = $toRaw;
            $_POST['_cc'] = $ccRaw;
            $_POST['_bcc'] = $bccRaw;
            $_POST['_subject'] = $subjectRaw;
            $_POST['_charset'] = RCUBE_CHARSET;
            $_POST['_is_html'] = '1';
            if (!empty($COMPOSE['param']['sent_mbox'])) {
                $_POST['_store_target'] = $COMPOSE['param']['sent_mbox'];
            }

            $sendmail = new SatekInlineSendmail($COMPOSE, [
                'sendmail' => true,
                'error_handler' => $errorHandler,
                'charset' => RCUBE_CHARSET,
            ]);

            $headers = $sendmail->headers_input();
            if ($capturedError !== null || !is_array($headers)) {
                return [
                    'ok' => false,
                    'status' => 422,
                    'field' => $capturedField ?: 'to',
                    'error' => $capturedError ?: $this->label('send_failed'),
                ];
            }

            $COMPOSE['param']['message-id'] = $headers['Message-ID'] ?? '';
            $messageCharset = $sendmail->options['charset'] ?: RCUBE_CHARSET;

            $innerHtml = $this->assembleInnerHtml($rawBody, $fromVal, $mode, $includeQuote, $meta, $isHtml, $includeSig, $sigIdentity);

            $bstyle = [];
            $fontSize = rcmail_action::fontsize_defs($this->rc->config->get('default_font_size'));
            if ($fontSize && !is_array($fontSize)) {
                $bstyle[] = 'font-size: ' . $fontSize;
            }
            $fontFamily = rcmail_action::font_defs($this->rc->config->get('default_font'));
            if ($fontFamily && !is_array($fontFamily)) {
                $bstyle[] = 'font-family: ' . $fontFamily;
            }
            $styleAttr = !empty($bstyle) ? (' style="' . htmlspecialchars(implode('; ', $bstyle), ENT_QUOTES, 'UTF-8') . '"') : '';

            $fullHtml = "<html><head><meta http-equiv=\"Content-Type\" content=\"text/html; charset={$messageCharset}\" /></head><body{$styleAttr}>\r\n"
                . $innerHtml;

            if ($footer = $sendmail->generic_message_footer(true)) {
                $fullHtml .= "\r\n" . $footer;
            }
            $fullHtml .= "\r\n</body></html>\r\n";

            $attachments = $this->rc->list_uploaded_files($composeId);
            @set_time_limit(360);

            $MAIL_MIME = $sendmail->create_message($headers, $fullHtml, true, $attachments);
            if (!empty($attachments)) {
                rcmail_action_mail_send::add_attachments($sendmail, $MAIL_MIME, $attachments, true);
            }

            $plugin = $this->rc->plugins->exec_hook('message_ready', ['message' => $MAIL_MIME]);
            $MAIL_MIME = $plugin['message'];

            $sent = $sendmail->deliver_message($MAIL_MIME);
            if (!$sent || $capturedError !== null) {
                return [
                    'ok' => false,
                    'status' => 502,
                    'field' => 'smtp',
                    'error' => $capturedError ?: ($this->rc->gettext('sendingfailed') ?: $this->label('send_failed')),
                ];
            }

            $saved = $sendmail->save_message($MAIL_MIME);
            $storeTarget = (string) ($sendmail->options['store_target'] ?: $this->rc->config->get('sent_mbox', 'Sent'));

            // Clean temporary uploads & compose session now that SMTP succeeded
            $this->rc->delete_uploaded_files($composeId);
            if ($this->rc->session) {
                $this->rc->session->remove($sessionKey);
            } else {
                unset($_SESSION[$sessionKey]);
            }
            $_SESSION['last_compose_session'] = $composeId;

            $savedUid = 0;
            if (is_numeric($saved) && (int) $saved > 0) {
                $savedUid = (int) $saved;
            } elseif (!empty($headers['Message-ID']) && $storeTarget !== '') {
                $cleanMid = preg_replace('/[\r\n<>]+/', '', (string) $headers['Message-ID']);
                if ($cleanMid !== '') {
                    $storage->clear_cache($storeTarget);
                    $idx = $storage->search_once($storeTarget, 'HEADER Message-ID "' . $cleanMid . '"');
                    if ($idx && !$idx->is_empty()) {
                        $savedUid = (int) $idx->max();
                    }
                }
            }

            $record = null;
            $rendered = null;
            if ($savedUid > 0 && $storeTarget !== '') {
                $snippetFallback = mb_strimwidth(trim(preg_replace('/\s+/u', ' ', $plainForSnippet) ?: ''), 0, 128, '...', 'UTF-8');
                $resolver = new SatekConversationResolver($this->rc, $this->labelFn);
                $record = $resolver->resolveSingleRecord($storeTarget, $savedUid, $snippetFallback);

                $renderer = new SatekConversationMessageRenderer($this->rc);
                $rendered = $renderer->render($storeTarget, (string) $savedUid, true);
            }

            // Ensure card exists in response even if Sent folder is disabled (`dontsave`)
            if (!$record) {
                $record = $this->buildFallbackCard($headers, $plainForSnippet, $fromVal, $storeTarget, $savedUid, $attachments);
            }
            if (!$rendered || empty($rendered['ok'])) {
                $rendered = [
                    'ok' => true,
                    'id' => $record['id'],
                    'mbox' => $record['mbox'],
                    'uid' => $record['uid'],
                    'is_html' => true,
                    'body_html' => '<div class="message-htmlpart"><div class="rcmBody">' . $innerHtml . '</div></div>',
                    'has_remote_objects' => false,
                    'is_safe' => true,
                    'attachments' => [],
                    'headers_detail' => [
                        'from' => (string) ($headers['From'] ?? ''),
                        'to' => (string) ($headers['To'] ?? ''),
                        'cc' => (string) ($headers['Cc'] ?? ''),
                        'reply_to' => '',
                        'date' => $record['date_full'] ?? '',
                    ],
                ];
            }

            return [
                'ok' => true,
                'elapsed_ms' => round((microtime(true) - $tStart) * 1000, 1),
                'sent_mbox' => $storeTarget,
                'sent_uid' => $savedUid > 0 ? (string) $savedUid : '',
                'ref_mbox' => (string) ($meta['ref_mbox'] ?? ''),
                'ref_uid' => (string) ($meta['ref_uid'] ?? ''),
                'message' => $record,
                'body' => $rendered,
            ];
        } finally {
            foreach ($postKeys as $pk) {
                if (array_key_exists($pk, $backupPost)) {
                    $_POST[$pk] = $backupPost[$pk];
                } else {
                    unset($_POST[$pk]);
                }
            }
            if ($origFolder !== null && $origFolder !== '') {
                $storage->set_folder($origFolder);
            }
        }
    }

    private function formatIdentities(array $identities, string $composeMode, bool $topSig): array
    {
        $showSigPref = (int) $this->rc->config->get('show_sig', 1);
        $showSig = ($showSigPref === 1 || $showSigPref === 3)
            && ($composeMode === rcmail_sendmail::MODE_REPLY || $composeMode === rcmail_sendmail::MODE_FORWARD);

        $out = [];
        foreach ($identities as $row) {
            $id = (string) ($row['identity_id'] ?? '');
            $manualSigHtml = $this->buildSignatureHtml($row, $topSig);
            $sigHtml = $showSig ? $manualSigHtml : '';
            $email = rcube_utils::idn_to_utf8((string) ($row['email'] ?? ''));
            $name = trim((string) ($row['name'] ?? ''));
            $out[$id] = [
                'id' => $id,
                'name' => $name,
                'email' => $email,
                'label' => format_email_recipient($email, $name),
                'signature_html' => $sigHtml,
                'manual_signature_html' => $manualSigHtml,
            ];
        }
        return $out;
    }

    private function buildSignatureHtml(array $row, bool $topSig): string
    {
        $sigRaw = (string) ($row['signature'] ?? '');
        if (trim($sigRaw) === '') {
            return '';
        }
        $addSep = (bool) $this->rc->config->get('sig_separator', true);
        $sep = $topSig ? '---' : '-- ';
        if (!empty($row['html_signature'])) {
            $text = trim((string) $this->rc->html2text($sigRaw, ['links' => false]), "\r\n");
            $sigHtml = $sigRaw;
        } else {
            $text = trim($sigRaw, "\r\n");
            $t2h = new rcube_text2html($sigRaw, false);
            $sigHtml = $t2h->get_html();
        }
        if ($addSep && !preg_match('/^--[ -]\r?\n/m', $text)) {
            $sigHtml = $sep . '<br />' . $sigHtml;
        }
        return $sigHtml;
    }

    private function assembleInnerHtml(
        string $bodyInput,
        string $fromId,
        string $mode,
        bool $includeQuote,
        array $meta,
        bool $isHtml = false,
        bool $includeSig = true,
        string $sigIdentity = ''
    ): string {
        $userHtml = $isHtml ? $this->sanitizeInlineHtml($bodyInput) : $this->plainTextToHtml($bodyInput);
        $sigHtml = $this->resolveActiveSignatureHtml($fromId, $mode, $sigIdentity, $includeSig, $meta);

        $quoteHtml = '';
        if ($includeQuote || $mode === 'forward') {
            $quoteHtml = $mode === 'forward'
                ? (string) ($meta['quote_forward'] ?? '')
                : (string) ($meta['quote_reply'] ?? '');
        }

        $sigBelow = !empty($meta['sig_below']);
        $parts = [$userHtml];
        if ($sigHtml !== '' && !$sigBelow) {
            $parts[] = $sigHtml;
        }
        if ($quoteHtml !== '') {
            $parts[] = $quoteHtml;
        }
        if ($sigHtml !== '' && $sigBelow) {
            $parts[] = $sigHtml;
        }

        return implode("\r\n", array_filter($parts, static fn($s) => $s !== ''));
    }

    private function resolveActiveSignatureHtml(
        string $fromId,
        string $mode,
        string $sigIdentity,
        bool $includeSig,
        array $meta
    ): string {
        if (!$includeSig || $sigIdentity === 'none') {
            return '';
        }

        // Pull latest DB identity signatures so modal edits mid-reply apply immediately
        $topSig = !empty($meta['top_posting']) && empty($meta['sig_below']);
        $composeMode = ($mode === 'forward') ? rcmail_sendmail::MODE_FORWARD : rcmail_sendmail::MODE_REPLY;
        $liveIdentities = [];
        if ($this->rc->user) {
            $rawRows = (array) $this->rc->user->list_identities(null, true);
            $liveIdentities = $this->formatIdentitiesForPicker($rawRows, $topSig);
        }

        $targetId = $sigIdentity !== '' ? $sigIdentity : $fromId;
        if ($sigIdentity !== '' && !empty($liveIdentities[$sigIdentity]['signature_html'])) {
            return '<div id="signature">' . $liveIdentities[$sigIdentity]['signature_html'] . '</div>';
        }
        if ($sigIdentity === '') {
            // Automatic signature honors user show_sig preference
            $source = $meta['identities'] ?? [];
            if ($targetId !== '' && !empty($source[$targetId]['signature_html'])) {
                $html = $liveIdentities[$targetId]['signature_html'] ?? $source[$targetId]['signature_html'];
                return '<div id="signature">' . $html . '</div>';
            }
            if (!empty($source)) {
                $first = reset($source);
                if (!empty($first['signature_html'])) {
                    $firstId = (string) ($first['id'] ?? '');
                    $html = ($firstId !== '' && !empty($liveIdentities[$firstId]['signature_html']))
                        ? $liveIdentities[$firstId]['signature_html']
                        : $first['signature_html'];
                    return '<div id="signature">' . $html . '</div>';
                }
            }
        }
        return '';
    }

    private function formatIdentitiesForPicker(array $identities, bool $topSig): array
    {
        $out = [];
        foreach ($identities as $row) {
            $id = (string) ($row['identity_id'] ?? '');
            $out[$id] = ['id' => $id, 'signature_html' => $this->buildSignatureHtml($row, $topSig)];
        }
        return $out;
    }

    private function sanitizeInlineHtml(string $rawHtml): string
    {
        $trimmed = trim($rawHtml);
        if ($trimmed === '') {
            return '<div dir="ltr"><br /></div>';
        }
        if (class_exists('rcube_washtml')) {
            $washer = new rcube_washtml([
                'allow_remote' => true,
                'show_washed' => false,
                'charset' => RCUBE_CHARSET,
            ]);
            $washed = trim((string) $washer->wash($trimmed));
            $washed = preg_replace('/<!--\s*(?:html|head|body|script|style|iframe|object|embed)\b[^>]*-->/i', '', $washed) ?? $washed;
            $washed = preg_replace('/<\/?(?:html|head|body)\b[^>]*>/i', '', $washed) ?? $washed;
            $washed = trim($washed);
            if ($washed !== '') {
                return '<div dir="ltr">' . $washed . '</div>';
            }
        }
        return $this->plainTextToHtml(strip_tags($trimmed));
    }

    private function plainTextToHtml(string $plain): string
    {
        $norm = str_replace(["\r\n", "\r"], "\n", $plain);
        $trimmed = rtrim($norm, "\n");
        if ($trimmed === '') {
            return '<div dir="ltr"><br /></div>';
        }
        $lines = explode("\n", $trimmed);
        $escaped = array_map(static function ($line) {
            if ($line === '') {
                return '<br />';
            }
            $q = htmlspecialchars($line, ENT_QUOTES, 'UTF-8');
            return '<div>' . $q . '</div>';
        }, $lines);
        return '<div dir="ltr">' . implode("\n", $escaped) . '</div>';
    }

    private function buildQuoteHtml(rcube_message $message, string $mode, string $composeId): string
    {
        $preferHtml = true;
        $stripSig = (bool) $this->rc->config->get('strip_existing_sig', true);
        $body = '';

        $skipMimeIds = [];
        if (!empty($message->parts)) {
            foreach ($message->mime_parts() as $part) {
                if ($part->mimetype === 'message/rfc822') {
                    $skipMimeIds[] = $part->mime_id;
                }
            }

            $cidMap = $this->mapInlineCids($message, $composeId);

            foreach ($message->parts as $part) {
                if ($part->type !== 'content' || empty($part->size) || $message->is_attachment($part)) {
                    continue;
                }
                foreach ($skipMimeIds as $mid) {
                    if (str_starts_with($part->mime_id, $mid . '.')) {
                        continue 2;
                    }
                }
                $partRaw = $message->get_part_body($part->mime_id, true);
                if ($partRaw === false || $partRaw === '') {
                    continue;
                }

                if ($part->ctype_secondary === 'html') {
                    $partHtml = rcmail_action_mail_index::wash_html($partRaw, [
                        'safe' => true,
                        'css_prefix' => 'iq' . substr(md5($composeId), 0, 5),
                        'add_comments' => false,
                        'ignore_elements' => ['body'],
                    ], $cidMap);
                } else {
                    if ($stripSig) {
                        $partRaw = rcmail_action_mail_compose::remove_signature($partRaw);
                    }
                    $partHtml = rcmail_action_mail_index::plain_body($partRaw);
                }
                $body .= ($body !== '' ? '<br />' : '') . $partHtml;
            }
        } elseif (!empty($message->body)) {
            $raw = $stripSig ? rcmail_action_mail_compose::remove_signature($message->body) : $message->body;
            $body = rcmail_action_mail_index::plain_body($raw);
        }

        if (trim($body) === '') {
            return '';
        }

        if ($mode === 'forward') {
            $header = rcmail_action_mail_compose::get_forward_header($message, $preferHtml, true);
            return '<div class="satek-forward-block">' . $header . trim($body, "\r\n") . '</div>';
        }

        $intro = $this->buildDecodedReplyHeader($message);
        $bStyle = 'padding: 0 0.4em; border-left: #1010ff 2px solid; margin: 0';
        return '<br /><p id="reply-intro">' . rcube::Q($intro) . '</p>'
            . '<blockquote type="cite" style="' . $bStyle . '">' . $body . '</blockquote>';
    }

    private function buildDecodedReplyHeader(rcube_message $message): string
    {
        if (empty($message->headers)) {
            return '';
        }
        $list = rcube_mime::decode_address_list(
            (string) $message->get_header('from'),
            1,
            true,
            $message->headers->charset ?: RCUBE_CHARSET
        );
        $from = !empty($list) ? reset($list) : [];
        $sender = !empty($from['name'])
            ? (string) $from['name']
            : rcube_utils::idn_to_utf8((string) ($from['mailto'] ?? ''));

        return (string) $this->rc->gettext([
            'name' => 'mailreplyintro',
            'vars' => [
                'date' => $this->rc->format_date($message->get_header('date'), $this->rc->config->get('date_long')),
                'sender' => $sender,
            ],
        ]);
    }

    private function mapInlineCids(rcube_message $message, string $composeId): array
    {
        $map = [];
        foreach ($message->mime_parts() as $pid => $part) {
            if (empty($part->content_id)) {
                continue;
            }
            $saved = rcmail_action_mail_compose::save_attachment($message, $pid, $composeId);
            if ($saved && !empty($saved['id'])) {
                $map['cid:' . $part->content_id] = sprintf(
                    '%s&_id=%s&_action=display-attachment&_file=rcmfile%s',
                    $this->rc->url(['_task' => 'mail']),
                    $composeId,
                    $saved['id']
                );
            }
        }
        return $map;
    }

    private function attachOriginalFilesForForward(rcube_message $message, string $composeId): array
    {
        $chips = [];
        if (empty($message->attachments)) {
            return $chips;
        }
        foreach ($message->attachments as $attach) {
            $saved = rcmail_action_mail_compose::save_attachment($message, $attach->mime_id, $composeId);
            if ($saved && !empty($saved['id'])) {
                $chips[] = $this->formatUploadedChip($saved);
            }
        }
        return $chips;
    }

    private function checkMessageSizeLimit(string $composeId, int $newSize, string $mimetype): ?string
    {
        $limit = parse_bytes($this->rc->config->get('max_message_size'));
        if (!$limit) {
            return null;
        }
        $total = 10 * 1024;
        foreach ($this->rc->list_uploaded_files($composeId) as $att) {
            $mult = ($att['mimetype'] ?? '') === 'message/rfc822' ? 1 : 1.33;
            $total += ((int) ($att['size'] ?? 0)) * $mult;
        }
        $mult = $mimetype === 'message/rfc822' ? 1 : 1.33;
        $total += $newSize * $mult;
        if ($total > $limit) {
            $limitStr = rcmail_action::show_bytes($limit);
            return $this->rc->gettext(['name' => 'msgsizeerror', 'vars' => ['size' => $limitStr]]);
        }
        return null;
    }

    private function formatUploadedChip(array $attachment): array
    {
        $name = (string) ($attachment['name'] ?? 'file');
        $mime = (string) ($attachment['mimetype'] ?? 'application/octet-stream');
        return [
            'id' => (string) $attachment['id'],
            'name' => $name,
            'size' => rcmail_action::show_bytes((int) ($attachment['size'] ?? 0)),
            'mimetype' => $mime,
            'class_name' => rcube_utils::file2class($mime, $name),
        ];
    }

    private function buildFallbackCard(array $headers, string $plainBody, string $fromId, string $mbox, int $uid, array $attachments): array
    {
        $fromList = rcube_mime::decode_address_list((string) ($headers['From'] ?? ''), 1, true, RCUBE_CHARSET);
        $fromItem = !empty($fromList) ? reset($fromList) : [];
        $fromEmail = (string) ($fromItem['mailto'] ?? $fromId);
        $fromName = trim((string) ($fromItem['name'] ?? ''));
        if ($fromName === '') {
            $fromName = $fromEmail;
        }
        $resolver = new SatekConversationResolver($this->rc, $this->labelFn);
        $tempId = $mbox . ':' . ($uid > 0 ? $uid : ('tmp_' . substr(md5((string) ($headers['Message-ID'] ?? microtime())), 0, 8)));

        return [
            'id' => $tempId,
            'mbox' => $mbox ?: 'Sent',
            'uid' => (string) $uid,
            'folder_labels' => [['mbox' => $mbox ?: 'Sent', 'label' => $this->label('folder_sent'), 'type' => 'sent']],
            'duplicates' => [],
            'message_id' => (string) ($headers['Message-ID'] ?? ''),
            'from' => [
                'name' => $fromName,
                'email' => rcube_utils::idn_to_utf8($fromEmail),
                'initials' => $resolver->publicInitials($fromName, $fromEmail),
                'hue' => 168,
                'is_self' => true,
                'palette' => 'self',
            ],
            'to' => $this->parseAddrChips((string) ($headers['To'] ?? '')),
            'cc' => $this->parseAddrChips((string) ($headers['Cc'] ?? '')),
            'date_iso' => date('c'),
            'date_short' => $this->rc->format_date(date('r')),
            'date_full' => $this->rc->format_date(date('r'), $this->rc->config->get('date_long', 'x')),
            'snippet' => mb_strimwidth(trim(preg_replace('/\s+/u', ' ', $plainBody) ?: ''), 0, 128, '...', 'UTF-8'),
            'flags' => ['seen' => true, 'flagged' => false, 'answered' => false, 'draft' => false],
            'has_attachments' => !empty($attachments),
            'is_current' => false,
            'is_expanded' => true,
            'body_loaded' => true,
        ];
    }

    private function parseAddrChips(string $raw): array
    {
        if (trim($raw) === '') {
            return [];
        }
        $out = [];
        foreach ((array) rcube_mime::decode_address_list($raw, 10, true, RCUBE_CHARSET) as $item) {
            $email = rcube_utils::idn_to_utf8((string) ($item['mailto'] ?? ''));
            $name = trim((string) ($item['name'] ?? ''));
            if ($email !== '' || $name !== '') {
                $out[] = ['name' => $name !== '' ? $name : $email, 'email' => $email];
            }
        }
        return $out;
    }

    private function label(string $key, array $vars = []): string
    {
        $fn = $this->labelFn;
        $val = empty($vars) ? $fn($key) : $fn(['name' => $key, 'vars' => $vars]);
        return is_string($val) ? $val : $key;
    }
}

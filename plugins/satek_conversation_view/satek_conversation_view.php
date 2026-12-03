<?php

require_once __DIR__ . '/lib/ConversationResolver.php';
require_once __DIR__ . '/lib/MessageRenderer.php';
require_once __DIR__ . '/lib/InlineMailer.php';
require_once __DIR__ . '/lib/ThreadingLock.php';

/**
 * Gmail-Grade Cross-Folder Conversation View for Satek Webmail.
 *
 * - Runs 100% as a standalone plugin (zero core program/ edits)
 * - Resolves cross-folder threads across INBOX <-> Sent (excluding Drafts clutter)
 * - Bootstraps thread timeline inside show.php while IMAP is already authenticated
 * - Provides AJAX endpoint plugin.satek_conv_msg for lazy loading collapsed cards
 */
class satek_conversation_view extends rcube_plugin
{
    public $task = 'mail|settings';

    private const PREF_KEY = 'satek_conversation_view';

    /** @var rcmail */
    private $rc;

    /** @var bool */
    private $renderingBody = false;

    #[\Override]
    public function init()
    {
        $this->rc = rcmail::get_instance();
        $this->add_texts('localization/', false);

        // Single-owner invariant: enforce threaded grouping across config, prefs, and requests
        $this->add_hook('config_get', [$this, 'on_config_get']);
        $this->add_hook('preferences_update', [$this, 'on_preferences_update']);
        $this->add_hook('ready', [$this, 'on_ready']);

        if ($this->rc->task === 'mail') {
            $this->add_hook('storage_init', [$this, 'on_storage_init']);
            $this->add_hook('messages_list', [$this, 'on_messages_list']);
            if ($this->rc->action === 'preview' || $this->rc->action === 'show') {
                $this->register_assets();
                $this->add_hook('render_page', [$this, 'on_render_page']);
            }
            $this->register_action('plugin.satek_conv_msg', [$this, 'action_load_message']);
            $this->register_action('plugin.satek_conv_reply_init', [$this, 'action_reply_init']);
            $this->register_action('plugin.satek_conv_send', [$this, 'action_send_reply']);
            $this->register_action('plugin.satek_conv_popout', [$this, 'action_prepare_popout']);
            $this->register_action('plugin.satek_conv_upload', [$this, 'action_upload_attachment']);
            $this->register_action('plugin.satek_conv_attach_del', [$this, 'action_delete_attachment']);
            $this->register_action('plugin.satek_conv_discard', [$this, 'action_discard_reply']);
        } elseif ($this->rc->task === 'settings') {
            $this->add_hook('folder_form', [$this, 'on_folder_form']);
            $this->add_hook('folder_create', [$this, 'on_folder_save']);
            $this->add_hook('folder_update', [$this, 'on_folder_save']);

            $dontOverride = (array) $this->rc->config->get('dont_override', []);
            if (!in_array(self::PREF_KEY, $dontOverride, true)) {
                $this->add_hook('preferences_list', [$this, 'on_preferences_list']);
                $this->add_hook('preferences_save', [$this, 'on_preferences_save']);
            }
        }
    }

    private function register_assets(): void
    {
        if ($this->is_enabled()) {
            $this->include_script('satek_conversation_view.js');
        }
    }

    private function is_enabled(): bool
    {
        if (!$this->rc->user || empty($this->rc->user->ID)) {
            return false;
        }
        $val = $this->rc->config->get(self::PREF_KEY, true);
        return (bool) $val;
    }

    /**
     * Request automated/entity-ref headers within Roundcube's existing list FETCH roundtrip.
     */
    public function on_storage_init($args)
    {
        $existing = preg_split('/\s+/', trim((string) ($args['fetch_headers'] ?? '')), -1, PREG_SPLIT_NO_EMPTY) ?: [];
        $lowerMap = array_change_key_case(array_flip($existing), CASE_LOWER);
        foreach (SatekThreadGroupingPolicy::EXTRA_FETCH_HEADERS as $hdr) {
            if (!isset($lowerMap[strtolower($hdr)])) {
                $existing[] = $hdr;
            }
        }
        $args['fetch_headers'] = implode(' ', $existing);
        return $args;
    }

    /**
     * Enrich mailbox page rows with Dovecot PREVIEW snippets, INBOX <-> Sent
     * conversation counts/participants, and ThreadGroupingPolicy detached tree cleanup.
     */
    public function on_messages_list($args)
    {
        if (!$this->is_enabled() || empty($args['messages']) || !is_array($args['messages'])) {
            return $args;
        }

        $mbox = (string) ($this->rc->storage->get_folder() ?? '');
        try {
            $resolver = new SatekConversationResolver($this->rc, [$this, 'gettext']);
            $enriched = $resolver->enrichMessageList($mbox, $args['messages']);
            $this->rc->output->set_env('satek_conv_list', $enriched);
        } catch (\Throwable $e) {
            rcube::raise_error([
                'code' => 500,
                'type' => 'php',
                'message' => 'satek_conversation_view messages_list failed: ' . $e->getMessage(),
            ], true, false);
        }

        return $args;
    }

    public function on_render_page($args)
    {
        if (($args['template'] ?? '') !== 'message' || $this->renderingBody || !$this->is_enabled()) {
            return $args;
        }

        // Skip standalone print view or sub-part rfc822 preview
        if ($this->rc->action === 'print' || !empty($_GET['_safe_only'])) {
            return $args;
        }

        $msgId = rcube_utils::get_input_string('_uid', rcube_utils::INPUT_GET);
        if ($msgId === '' || preg_match('/\.[0-9.]+$/', $msgId)) {
            return $args;
        }

        $uid = preg_replace('/[^0-9]/', '', $msgId);
        $mbox = (string) $this->rc->storage->get_folder();
        if ($uid === '' || $mbox === '') {
            return $args;
        }

        $this->renderingBody = true;
        try {
            $resolver = new SatekConversationResolver($this->rc, [$this, 'gettext']);
            $conv = $resolver->resolve($mbox, $uid);
            if (!$conv || empty($conv['messages'])) {
                return $args;
            }

            // Expose Roundcube TinyMCE editor_config + assets natively inside inline composer frame
            $defFont = rcmail_action::font_defs($this->rc->config->get('default_font'));
            if ($defFont && !is_array($defFont) && !$this->rc->output->get_env('default_font')) {
                $this->rc->output->set_env('default_font', $defFont);
            }
            $defSize = rcmail_action::fontsize_defs($this->rc->config->get('default_font_size'));
            if ($defSize && !is_array($defSize) && !$this->rc->output->get_env('default_font_size')) {
                $this->rc->output->set_env('default_font_size', $defSize);
            }
            rcmail_action::html_editor();

            // Pre-render the newest message if user opened an older message, so zero spinner on open
            $preloaded = [];
            $currentId = (string) ($conv['current']['id'] ?? '');
            $newestId = (string) ($conv['newest_id'] ?? '');
            $renderer = new SatekConversationMessageRenderer($this->rc);

            if ($newestId !== '' && $newestId !== $currentId) {
                foreach ($conv['messages'] as $m) {
                    if ($m['id'] === $newestId) {
                        try {
                            $rendered = $renderer->render($m['mbox'], $m['uid'], false);
                            if (!empty($rendered['ok'])) {
                                $preloaded[$newestId] = $rendered;
                            }
                        } catch (\Throwable $e) {
                            rcube::raise_error(['code' => 500, 'type' => 'php', 'message' => 'satek_conversation_view preload failed: ' . $e->getMessage()], true, false);
                        }
                        break;
                    }
                }
            }

            // Always include header_detail for currently focused message so "to me" / Details works cleanly
            foreach ($conv['messages'] as $m) {
                if ($m['id'] === $currentId) {
                    try {
                        $renderedCur = $renderer->render($m['mbox'], $m['uid'], !empty($_GET['_safe']));
                        if (!empty($renderedCur['ok'])) {
                            $preloaded[$currentId] = $renderedCur;
                        }
                    } catch (\Throwable $e) {
                        rcube::raise_error(['code' => 500, 'type' => 'php', 'message' => 'satek_conversation_view preload current failed: ' . $e->getMessage()], true, false);
                    }
                    break;
                }
            }

            $payload = $conv + [
                'preloaded' => $preloaded,
                'token' => $this->rc->get_request_token(),
                'sig_quick_enabled' => in_array('satek_signature_quick', (array) $this->rc->config->get('plugins', []), true),
                'sig_modal_url' => $this->rc->url(['_task' => 'settings', '_action' => 'plugin.satek_signature', '_framed' => 1]),
                'endpoints' => [
                    'load_message' => $this->rc->url(['_task' => 'mail', '_action' => 'plugin.satek_conv_msg']),
                    'reply_init' => $this->rc->url(['_task' => 'mail', '_action' => 'plugin.satek_conv_reply_init']),
                    'send_reply' => $this->rc->url(['_task' => 'mail', '_action' => 'plugin.satek_conv_send']),
                    'popout_compose' => $this->rc->url(['_task' => 'mail', '_action' => 'plugin.satek_conv_popout']),
                    'upload_attach' => $this->rc->url(['_task' => 'mail', '_action' => 'plugin.satek_conv_upload']),
                    'delete_attach' => $this->rc->url(['_task' => 'mail', '_action' => 'plugin.satek_conv_attach_del']),
                    'discard_reply' => $this->rc->url(['_task' => 'mail', '_action' => 'plugin.satek_conv_discard']),
                    'mark' => $this->rc->url(['_task' => 'mail', '_action' => 'mark']),
                    'move' => $this->rc->url(['_task' => 'mail', '_action' => 'move']),
                    'delete' => $this->rc->url(['_task' => 'mail', '_action' => 'delete']),
                    'compose' => $this->rc->url(['_task' => 'mail', '_action' => 'compose']),
                    'show' => $this->rc->url(['_task' => 'mail', '_action' => 'show']),
                ],
                'labels' => [
                    'expand_all' => $this->gettext('expand_all'),
                    'collapse_all' => $this->gettext('collapse_all'),
                    'older_messages' => $this->gettext('older_messages'),
                    'loading_message' => $this->gettext('loading_message'),
                    'load_error' => $this->gettext('load_error'),
                    'retry' => $this->gettext('retry'),
                    'to_me' => $this->gettext('to_me'),
                    'self_badge' => $this->gettext('self_badge'),
                    'to_prefix' => $this->gettext('to_prefix'),
                    'from_label' => $this->gettext('from_label'),
                    'to_label' => $this->gettext('to_label'),
                    'cc_label' => $this->gettext('cc_label'),
                    'date_label' => $this->gettext('date_label'),
                    'replyto_label' => $this->gettext('replyto_label'),
                    'show_details' => $this->gettext('show_details'),
                    'hide_details' => $this->gettext('hide_details'),
                    'toggle_quotes' => $this->gettext('toggle_quotes'),
                    'hide_quotes' => $this->gettext('hide_quotes'),
                    'blocked_images_msg' => $this->gettext('blocked_images_msg'),
                    'allow_images' => $this->gettext('allow_images'),
                    'reply' => $this->gettext('reply'),
                    'reply_all' => $this->gettext('reply_all'),
                    'forward' => $this->gettext('forward'),
                    'edit_draft' => $this->gettext('edit_draft'),
                    'star' => $this->gettext('star'),
                    'unstar' => $this->gettext('unstar'),
                    'mark_unread' => $this->gettext('mark_unread'),
                    'delete_msg' => $this->gettext('delete_msg'),
                    'confirm_delete' => $this->gettext('confirm_delete'),
                    'more_actions' => $this->gettext('more_actions'),
                    'open_standalone' => $this->gettext('open_standalone'),
                    'draft_badge' => $this->gettext('draft_badge'),
                    'attachment_open' => $this->gettext('attachment_open'),
                    'attachment_download' => $this->gettext('attachment_download'),
                    'messages_count' => $this->gettext('messages_count'),
                    'inline_reply_placeholder' => $this->gettext('inline_reply_placeholder'),
                    'inline_loading_reply' => $this->gettext('inline_loading_reply'),
                    'inline_mode_reply' => $this->gettext('inline_mode_reply'),
                    'inline_mode_reply_all' => $this->gettext('inline_mode_reply_all'),
                    'inline_mode_forward' => $this->gettext('inline_mode_forward'),
                    'from_label_short' => $this->gettext('from_label_short'),
                    'to_label_short' => $this->gettext('to_label_short'),
                    'cc_label_short' => $this->gettext('cc_label_short'),
                    'bcc_label_short' => $this->gettext('bcc_label_short'),
                    'subject_label' => $this->gettext('subject_label'),
                    'show_cc_bcc' => $this->gettext('show_cc_bcc'),
                    'popout_compose' => $this->gettext('popout_compose'),
                    'send_btn' => $this->gettext('send_btn'),
                    'sending_btn' => $this->gettext('sending_btn'),
                    'attach_btn' => $this->gettext('attach_btn'),
                    'discard_btn' => $this->gettext('discard_btn'),
                    'remove_attachment' => $this->gettext('remove_attachment'),
                    'include_quote_label' => $this->gettext('include_quote_label'),
                    'sent_success' => $this->gettext('sent_success'),
                    'send_failed' => $this->gettext('send_failed'),
                    'send_session_expired' => $this->gettext('send_session_expired'),
                    'recipient_required' => $this->gettext('recipient_required'),
                    'discard_confirm' => $this->gettext('discard_confirm'),
                    'switch_composer_confirm' => $this->gettext('switch_composer_confirm'),
                    'rich_toggle' => $this->gettext('rich_toggle'),
                    'signature_btn' => $this->gettext('signature_btn'),
                    'insertsig_section' => $this->gettext('insertsig_section'),
                    'no_sig_option' => $this->gettext('no_sig_option'),
                    'manage_sig' => $this->gettext('manage_sig'),
                ],
            ];

            $json = json_encode(
                $payload,
                JSON_UNESCAPED_UNICODE | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT
            );

            if (is_string($json) && !empty($args['content'])) {
                $tag = '<script type="application/json" id="satek-conv-bootstrap">' . $json . '</script>';
                if (stripos($args['content'], '</body>') !== false) {
                    $args['content'] = preg_replace('/<\/body>/i', $tag . '</body>', $args['content'], 1);
                } else {
                    $args['content'] .= $tag;
                }
            }
        } catch (\Throwable $e) {
            rcube::raise_error([
                'code' => 500,
                'type' => 'php',
                'message' => 'satek_conversation_view bootstrap failed: ' . $e->getMessage(),
            ], true, false);
        } finally {
            $this->renderingBody = false;
        }

        return $args;
    }

    /**
     * AJAX JSON endpoint to lazy-load a single collapsed conversation message.
     */
    public function action_load_message(): void
    {
        if (!$this->rc->user || empty($this->rc->user->ID)) {
            $this->send_json(['ok' => false, 'error' => 'unauthorized'], 401);
        }

        if (!$this->is_enabled()) {
            $this->send_json(['ok' => false, 'error' => 'disabled'], 403);
        }

        $mbox = rcube_utils::get_input_string('_mbox', rcube_utils::INPUT_GET);
        $uid = rcube_utils::get_input_string('_uid', rcube_utils::INPUT_GET);
        $safe = rcube_utils::get_input_string('_safe', rcube_utils::INPUT_GET) === '1';

        if ($mbox === '' || !preg_match('/^[0-9]+$/', $uid)) {
            $this->send_json(['ok' => false, 'error' => 'invalid_params'], 400);
        }

        $result = $this->with_html_output(function () use ($mbox, $uid, $safe) {
            $renderer = new SatekConversationMessageRenderer($this->rc);
            return $renderer->render($mbox, $uid, $safe);
        });

        if (empty($result['ok'])) {
            $this->send_json($result, 404);
        }

        $this->send_json($result, 200);
    }

    /**
     * Initialize an inline Reply / Reply-All / Forward compose session in $_SESSION.
     */
    public function action_reply_init(): void
    {
        $this->require_active_plugin();

        $mbox = rcube_utils::get_input_string('_mbox', rcube_utils::INPUT_POST)
            ?: rcube_utils::get_input_string('_mbox', rcube_utils::INPUT_GET);
        $uid = rcube_utils::get_input_string('_uid', rcube_utils::INPUT_POST)
            ?: rcube_utils::get_input_string('_uid', rcube_utils::INPUT_GET);
        $mode = rcube_utils::get_input_string('_mode', rcube_utils::INPUT_POST)
            ?: rcube_utils::get_input_string('_mode', rcube_utils::INPUT_GET)
            ?: 'reply';

        $res = $this->with_html_output(function () use ($mbox, $uid, $mode) {
            $mailer = new SatekConversationInlineMailer($this->rc, [$this, 'gettext']);
            return $mailer->initSession($mbox, $uid, $mode);
        });
        $this->send_json($res, !empty($res['ok']) ? 200 : 400);
    }

    /**
     * Send the inline Reply / Reply-All / Forward email via rcmail_sendmail and return the rendered card.
     */
    public function action_send_reply(): void
    {
        $this->require_active_plugin();

        $composeId = rcube_utils::get_input_string('_compose_id', rcube_utils::INPUT_POST);
        $input = [
            'mode' => rcube_utils::get_input_string('_mode', rcube_utils::INPUT_POST),
            'from' => rcube_utils::get_input_string('_from', rcube_utils::INPUT_POST, true),
            'to' => rcube_utils::get_input_string('_to', rcube_utils::INPUT_POST, true),
            'cc' => rcube_utils::get_input_string('_cc', rcube_utils::INPUT_POST, true),
            'bcc' => rcube_utils::get_input_string('_bcc', rcube_utils::INPUT_POST, true),
            'subject' => rcube_utils::get_input_string('_subject', rcube_utils::INPUT_POST, true),
            'body' => rcube_utils::get_input_string('_body', rcube_utils::INPUT_POST, true),
            'is_html' => rcube_utils::get_input_string('_is_html', rcube_utils::INPUT_POST) === '1',
            'include_sig' => rcube_utils::get_input_string('_include_sig', rcube_utils::INPUT_POST) !== '0',
            'sig_identity' => rcube_utils::get_input_string('_sig_identity', rcube_utils::INPUT_POST, true),
            'include_quote' => rcube_utils::get_input_string('_include_quote', rcube_utils::INPUT_POST) === '1',
        ];
        $res = $this->with_html_output(function () use ($composeId, $input) {
            $mailer = new SatekConversationInlineMailer($this->rc, [$this, 'gettext']);
            return $mailer->sendMessage($composeId, $input);
        });

        $status = !empty($res['ok']) ? 200 : (int) ($res['status'] ?? 422);
        $this->send_json($res, $status);
    }

    /**
     * Save typed inline composer fields into $_SESSION['compose_data_*'] before popping out to full Compose.
     */
    public function action_prepare_popout(): void
    {
        $this->require_active_plugin();

        $composeId = rcube_utils::get_input_string('_compose_id', rcube_utils::INPUT_POST);
        $input = [
            'mode' => rcube_utils::get_input_string('_mode', rcube_utils::INPUT_POST),
            'from' => rcube_utils::get_input_string('_from', rcube_utils::INPUT_POST, true),
            'to' => rcube_utils::get_input_string('_to', rcube_utils::INPUT_POST, true),
            'cc' => rcube_utils::get_input_string('_cc', rcube_utils::INPUT_POST, true),
            'bcc' => rcube_utils::get_input_string('_bcc', rcube_utils::INPUT_POST, true),
            'subject' => rcube_utils::get_input_string('_subject', rcube_utils::INPUT_POST, true),
            'body' => rcube_utils::get_input_string('_body', rcube_utils::INPUT_POST, true),
            'is_html' => rcube_utils::get_input_string('_is_html', rcube_utils::INPUT_POST) === '1',
            'include_sig' => rcube_utils::get_input_string('_include_sig', rcube_utils::INPUT_POST) !== '0',
            'sig_identity' => rcube_utils::get_input_string('_sig_identity', rcube_utils::INPUT_POST, true),
            'include_quote' => rcube_utils::get_input_string('_include_quote', rcube_utils::INPUT_POST) === '1',
        ];
        $res = $this->with_html_output(function () use ($composeId, $input) {
            $mailer = new SatekConversationInlineMailer($this->rc, [$this, 'gettext']);
            return $mailer->preparePopout($composeId, $input);
        });

        $this->send_json($res, !empty($res['ok']) ? 200 : 410);
    }

    /**
     * Upload a single attachment into Roundcube's native compose upload store.
     */
    public function action_upload_attachment(): void
    {
        $this->require_active_plugin();

        $composeId = rcube_utils::get_input_string('_compose_id', rcube_utils::INPUT_POST);
        $file = $_FILES['_file'] ?? [];
        if (empty($file) || !is_array($file)) {
            $this->send_json(['ok' => false, 'error' => $this->rc->gettext('fileuploaderror') ?: 'No file uploaded'], 400);
        }

        $mailer = new SatekConversationInlineMailer($this->rc, [$this, 'gettext']);
        $res = $mailer->uploadAttachment($composeId, $file);
        $this->send_json($res, !empty($res['ok']) ? 200 : 422);
    }

    /**
     * Delete a pending attachment from the inline compose session.
     */
    public function action_delete_attachment(): void
    {
        $this->require_active_plugin();

        $composeId = rcube_utils::get_input_string('_compose_id', rcube_utils::INPUT_POST);
        $fileId = rcube_utils::get_input_string('_file_id', rcube_utils::INPUT_POST);
        $mailer = new SatekConversationInlineMailer($this->rc, [$this, 'gettext']);
        $res = $mailer->deleteAttachment($composeId, $fileId);
        $this->send_json($res, !empty($res['ok']) ? 200 : 400);
    }

    /**
     * Discard unsent inline compose session and clean uploaded temp files.
     */
    public function action_discard_reply(): void
    {
        $this->require_active_plugin();

        $composeId = rcube_utils::get_input_string('_compose_id', rcube_utils::INPUT_POST);
        $mailer = new SatekConversationInlineMailer($this->rc, [$this, 'gettext']);
        $mailer->discardSession($composeId);
        $this->send_json(['ok' => true], 200);
    }

    private function require_active_plugin(): void
    {
        if (!$this->rc->user || empty($this->rc->user->ID)) {
            $this->send_json(['ok' => false, 'error' => 'unauthorized'], 401);
        }
        if (!$this->is_enabled()) {
            $this->send_json(['ok' => false, 'error' => 'disabled'], 403);
        }
    }

    /**
     * Roundcube AJAX requests initialize rcmail_output_json (which lacks asset_url() needed by wash_html).
     * Temporarily swap in rcmail_output_html while washing/rendering email HTML, then restore cleanly.
     */
    private function with_html_output(callable $fn)
    {
        $origOutput = $this->rc->output;
        $swapped = false;
        if (!$origOutput || !method_exists($origOutput, 'asset_url')) {
            $this->rc->output = new rcmail_output_html();
            $swapped = true;
        }
        try {
            return $fn();
        } finally {
            if ($swapped) {
                $this->rc->output = $origOutput;
            }
        }
    }

    public function on_preferences_list($args)
    {
        if (($args['section'] ?? '') !== 'mailview') {
            return $args;
        }

        $fieldId = self::PREF_KEY;
        $checkbox = new html_checkbox(['name' => '_' . $fieldId, 'id' => $fieldId, 'value' => 1]);
        $args['blocks']['main']['options'][$fieldId] = [
            'title' => html::label($fieldId, rcube::Q($this->gettext('pref_enable'))),
            'content' => $checkbox->show($this->is_enabled() ? 1 : 0),
        ];

        return $args;
    }

    public function on_preferences_save($args)
    {
        if (($args['section'] ?? '') === 'mailview') {
            $args['prefs'][self::PREF_KEY] = !empty($_POST['_' . self::PREF_KEY]);
        }

        return $args;
    }

    /**
     * Lock default_list_mode and neutralize any legacy false values in message_threading.
     */
    public function on_config_get($args)
    {
        if (isset($args['name'])) {
            $args['result'] = SatekThreadingLock::filterConfigGet((string) $args['name'], $args['result'] ?? null);
        }

        return $args;
    }

    /**
     * Prevent persisting message_threading=false through any Roundcube preference writer.
     */
    public function on_preferences_update($args)
    {
        if (isset($args['prefs']) && is_array($args['prefs'])) {
            $args['prefs'] = SatekThreadingLock::sanitizePrefsForSave($args['prefs']);
        }

        return $args;
    }

    /**
     * Enforce threaded mode before mail/index::init_env() or settings/folder_save executes.
     */
    public function on_ready($args)
    {
        $isSettings = (($args['task'] ?? $this->rc->task) === 'settings');
        SatekThreadingLock::enforceRequestInputs($_GET, $_POST, $_REQUEST, $isSettings);
        $this->rc->config->set('default_list_mode', 'threads', true);
        $curThreading = $this->rc->config->get('message_threading', []);
        if (is_array($curThreading)) {
            $this->rc->config->set('message_threading', SatekThreadingLock::normalizeThreadingMap($curThreading), true);
        }

        return $args;
    }

    /**
     * Remove Display mode (list vs threads) control from Settings -> Folders edit form.
     */
    public function on_folder_form($args)
    {
        if (isset($args['form']['props']['fieldsets']['settings']['content']['viewmode'])) {
            unset($args['form']['props']['fieldsets']['settings']['content']['viewmode']);
        }

        return $args;
    }

    /**
     * Keep folder creation/update locked to threaded mode even if _viewmode is submitted.
     */
    public function on_folder_save($args)
    {
        if (isset($args['record']['settings']) && is_array($args['record']['settings'])) {
            $args['record']['settings']['view_mode'] = 1;
        }
        SatekThreadingLock::enforceRequestInputs($_GET, $_POST, $_REQUEST, true);

        return $args;
    }

    private function send_json(array $payload, int $status = 200): void
    {
        while (ob_get_level() > 0) {
            ob_end_clean();
        }
        http_response_code($status);
        header('Content-Type: application/json; charset=UTF-8');
        echo json_encode($payload, JSON_UNESCAPED_UNICODE);
        exit;
    }
}

<?php

/**
 * Isolated per-message renderer reusing Roundcube's rcube_message + print_body + CID/attachment URLs.
 *
 * Always scopes css_prefix & container_id per (mbox, uid) and restores the active IMAP folder.
 */
class SatekConversationMessageRenderer
{
    /** @var rcmail */
    private $rc;

    /** @var rcube_storage */
    private $storage;

    public function __construct(rcmail $rc)
    {
        $this->rc = $rc;
        $this->storage = $rc->get_storage();
    }

    public function render(string $mbox, string $uid, bool $safe = false): array
    {
        $uidClean = preg_replace('/[^0-9.]/', '', $uid);
        if ($mbox === '' || $uidClean === '') {
            return ['ok' => false, 'error' => 'invalid_params'];
        }

        $origFolder = $this->storage->get_folder();

        try {
            $message = new rcube_message($uidClean, $mbox, $safe);
            if (empty($message->headers)) {
                return ['ok' => false, 'error' => 'not_found'];
            }

            // Ensure inline parts read from the target folder
            $this->storage->set_folder($mbox);

            $preferHtml = (bool) $this->rc->config->get('prefer_html', true);
            $safeMode = $message->is_safe || $safe;
            $bodyPartsHtml = '';
            $hasHtml = false;
            $partNo = 0;
            $safeSlug = preg_replace('/[^a-zA-Z0-9_-]/', '_', $mbox . '_' . $uidClean);

            if (!empty($message->parts)) {
                foreach ($message->parts as $part) {
                    if ($part->type === 'headers') {
                        $bodyPartsHtml .= $this->renderPartHeaders($part->headers);
                    } elseif ($part->type === 'content') {
                        if (!empty($part->realtype)) {
                            if ($part->realtype === 'multipart/encrypted' || $part->realtype === 'application/pkcs7-mime') {
                                $bodyPartsHtml .= html::span('part-notice', rcube::Q($this->rc->gettext('encryptedmessage')));
                            }
                            continue;
                        }
                        if (empty($part->size)) {
                            continue;
                        }
                        if (!rcube_utils::mem_check($part->size * 10)) {
                            $bodyPartsHtml .= rcmail_action_mail_show::part_too_big_message($message, $part->mime_id);
                            continue;
                        }

                        $rawBody = $message->get_part_body($part->mime_id, true);
                        if ($rawBody === false) {
                            $bodyPartsHtml .= html::span('part-notice', rcube::Q($this->rc->gettext('messageopenerror')));
                            continue;
                        }

                        $plugin = $this->rc->plugins->exec_hook('message_body_prefix', [
                            'part' => $part,
                            'prefix' => '',
                            'message' => $message,
                        ]);

                        $isPartHtml = ($part->ctype_secondary === 'html' && $preferHtml);
                        if ($isPartHtml) {
                            $hasHtml = true;
                        }
                        $containerClass = $isPartHtml ? 'message-htmlpart' : 'message-part';
                        $containerId = 'satek-cv-' . $safeSlug . '-' . (++$partNo);

                        $bodyArgs = [
                            'safe' => $safeMode,
                            'plain' => !$preferHtml,
                            'css_prefix' => 'cv' . substr(md5($safeSlug . '_' . $partNo), 0, 6),
                            'body_class' => 'rcmBody',
                            'container_id' => $containerId . '-body',
                            'container_attrib' => ['class' => $containerClass, 'id' => $containerId],
                        ];

                        $renderedPart = rcmail_action_mail_index::print_body($rawBody, $part, $bodyArgs);
                        $bodyPartsHtml .= html::div($bodyArgs['container_attrib'], ($plugin['prefix'] ?? '') . $renderedPart);
                    }
                }
            } elseif (isset($message->body) && rcube_utils::mem_check(strlen($message->body) * 10)) {
                $plugin = $this->rc->plugins->exec_hook('message_body_prefix', [
                    'part' => $message,
                    'prefix' => '',
                ]);
                $bodyPartsHtml .= html::div(
                    'message-part',
                    ($plugin['prefix'] ?? '') . rcmail_action_mail_index::plain_body($message->body)
                );
            }

            $blockedSrc = method_exists($this->rc->output, 'asset_url')
                ? (string) $this->rc->output->asset_url('program/resources/blocked.gif')
                : '';
            $hasRemoteObjects = !$safeMode && (
                str_contains($bodyPartsHtml, 'program/resources/blocked.gif')
                || ($blockedSrc !== '' && str_contains($bodyPartsHtml, $blockedSrc))
            );

            $attachments = $this->extractAttachments($message);
            $headersDetail = $this->extractHeaderDetails($message);

            return [
                'ok' => true,
                'id' => $mbox . ':' . $uidClean,
                'mbox' => $mbox,
                'uid' => $uidClean,
                'is_html' => $hasHtml,
                'body_html' => $bodyPartsHtml,
                'has_remote_objects' => $hasRemoteObjects,
                'is_safe' => $safeMode,
                'attachments' => $attachments,
                'headers_detail' => $headersDetail,
            ];
        } finally {
            if ($origFolder !== null && $origFolder !== '') {
                $this->storage->set_folder($origFolder);
            }
        }
    }

    private function extractAttachments(rcube_message $message): array
    {
        if (empty($message->attachments)) {
            return [];
        }

        $clientMimes = rcmail_action_mail_index::supported_mimetypes();
        $out = [];

        foreach ($message->attachments as $attach) {
            $filename = rcmail_action_mail_index::attachment_name($attach, true);
            $filesize = rcmail_action_mail_index::message_part_size($attach);
            $mimetype = rcube_mime::fix_mimetype($attach->mimetype);

            if ($mimetype === 'application/octet-stream' && ($type = rcube_mime::file_ext_type($filename))) {
                $mimetype = $type;
            }

            // Skip inline images referenced via cid:
            if (str_starts_with($mimetype, 'image/') && $message->is_referred_attachment($attach)) {
                continue;
            }

            $baseUrl = $message->get_part_url($attach->mime_id, false);
            $isImage = (bool) rcmail_action_mail_index::part_image_type($attach);
            $thumbUrl = null;
            if ($isImage && $this->rc->config->get('inline_images', true) && $this->rc->config->get('image_thumbnail_size', 240)) {
                $thumbUrl = $message->get_part_url($attach->mime_id, 'image') . '&_thumb=1';
            }

            $out[] = [
                'mime_id' => (string) $attach->mime_id,
                'name' => $filename,
                'size' => $filesize,
                'mimetype' => $mimetype,
                'class_name' => rcube_utils::file2class($mimetype, $filename),
                'supported' => in_array($mimetype, $clientMimes, true),
                'view_url' => $baseUrl ? $baseUrl . '&_frame=1' : null,
                'download_url' => $baseUrl ? $baseUrl . '&_download=1' : null,
                'thumb_url' => $thumbUrl,
                'empty' => ($mimetype !== 'message/rfc822' && empty($attach->size)),
            ];
        }

        return $out;
    }

    private function extractHeaderDetails(rcube_message $message): array
    {
        $h = $message->headers;
        $charset = !empty($h->charset) ? $h->charset : RCUBE_CHARSET;

        $formatAddrs = static function ($raw) use ($charset): string {
            if (trim((string) $raw) === '') {
                return '';
            }
            $list = rcube_mime::decode_address_list($raw, 25, true, $charset);
            $items = [];
            foreach ((array) $list as $addr) {
                $mail = rcube_utils::idn_to_utf8((string) ($addr['mailto'] ?? ''));
                $name = trim((string) ($addr['name'] ?? ''));
                if ($name !== '' && $mail !== '') {
                    $items[] = $name . ' <' . $mail . '>';
                } elseif ($mail !== '') {
                    $items[] = $mail;
                } elseif ($name !== '') {
                    $items[] = $name;
                }
            }
            return implode(', ', $items);
        };

        $dateStr = $this->rc->format_date(
            $h->date ?: ($h->internaldate ?? ''),
            $this->rc->config->get('date_long', 'x')
        );

        return [
            'from' => $formatAddrs($h->from ?? ''),
            'to' => $formatAddrs($h->to ?? ''),
            'cc' => $formatAddrs($h->cc ?? ''),
            'reply_to' => (!empty($h->replyto) && $h->replyto !== ($h->from ?? '')) ? $formatAddrs($h->replyto) : '',
            'date' => (string) $dateStr,
        ];
    }

    private function renderPartHeaders($headers): string
    {
        if (!is_object($headers)) {
            return '';
        }
        $charset = !empty($headers->charset) ? $headers->charset : RCUBE_CHARSET;
        $rows = '';
        foreach (['subject', 'from', 'to', 'cc', 'date'] as $k) {
            if (empty($headers->{$k})) {
                continue;
            }
            $val = $k === 'date'
                ? (string) $this->rc->format_date($headers->{$k}, $this->rc->config->get('date_long', 'x'))
                : rcube_mime::decode_header((string) $headers->{$k}, $charset);
            $rows .= '<tr><td class="header-title">' . rcube::Q($this->rc->gettext($k)) . '</td>'
                . '<td class="header ' . rcube::Q($k) . '">' . rcube::Q($val) . '</td></tr>';
        }
        if ($rows === '') {
            return '';
        }
        return '<div class="message-partheaders"><table class="headers-table"><tbody>' . $rows . '</tbody></table></div>';
    }
}

<?php

require_once __DIR__ . '/ThreadGroupingPolicy.php';

/**
 * Cross-folder Gmail-style conversation resolver for Roundcube + Dovecot IMAP.
 *
 * Traces related messages across INBOX <-> Sent (and Archive when active)
 * using RFC5322 Message-ID / In-Reply-To / References headers, deduplicates
 * self-copies sharing Message-ID, attaches cleaned Dovecot PREVIEW snippets,
 * enforces SatekThreadGroupingPolicy on fallback & thread trees, and restores
 * the active IMAP folder cleanly.
 */
class SatekConversationResolver
{
    public const MAX_THREAD_MESSAGES = 50;
    private const MAX_SEARCH_TERMS = 10;
    private const SUBJECT_FALLBACK_DAYS = SatekThreadGroupingPolicy::SUBJECT_FALLBACK_DAYS;
    private const MAX_LIST_PEER_UIDS = 200;
    private const MAX_LIST_NEWER_PREVIEWS = 25;

    /** @var rcmail */
    private $rc;

    /** @var rcube_storage */
    private $storage;

    /** @var callable */
    private $labelFn;

    /** @var array<string, bool>|null */
    private $selfEmailSet = null;

    public function __construct(rcmail $rc, callable $labelFn)
    {
        $this->rc = $rc;
        $this->storage = $rc->get_storage();
        $this->labelFn = $labelFn;
    }

    /**
     * Resolve cross-folder conversation timeline seeded from ($mbox, $uid).
     *
     * @return array|null Conversation metadata & ordered message list, or null when single/unsupported
     */
    public function resolve(string $seedMbox, string $seedUid): ?array
    {
        $seedUidInt = (int) preg_replace('/\.[0-9.]+$/', '', $seedUid);
        if ($seedUidInt <= 0 || $seedMbox === '') {
            return null;
        }

        if (!$this->storage->check_connection()) {
            return null;
        }

        $origFolder = $this->storage->get_folder();

        try {
            $special = $this->detectSpecialFolders();
            $trashMbox = $special['trash'];
            $junkMbox = $special['junk'];

            // Do not merge Deleted/Spam folders into live conversations
            if (
                ($trashMbox !== '' && $seedMbox === $trashMbox)
                || ($junkMbox !== '' && $seedMbox === $junkMbox)
            ) {
                return null;
            }

            $seedHeader = $this->storage->get_message_headers($seedUidInt, $seedMbox);
            if (!is_object($seedHeader) || empty($seedHeader->uid)) {
                return null;
            }

            $draftsMbox = $special['drafts'];
            $searchFolders = $this->buildSearchFolders($special, $seedMbox);

            $knownMsgIds = $this->extractHeaderIds($seedHeader);
            $matchedByFolder = [];
            $fetchedHeaders = [];
            $previewsByFolder = [];

            // Seed is always included even if viewing a single Draft inside Drafts
            $seedKey = $seedMbox . ':' . $seedUidInt;
            $fetchedHeaders[$seedKey] = $seedHeader;
            $matchedByFolder[$seedMbox][$seedUidInt] = $seedUidInt;

            // Pass 1 & optional Pass 2 discovery across target folders (excluding Drafts)
            if (!empty($knownMsgIds)) {
                $matched1 = $this->searchFoldersByIds($searchFolders, $knownMsgIds);
                $this->fetchMissing($matched1, $matchedByFolder, $fetchedHeaders, $previewsByFolder);

                // Collect any newly discovered parent/root Message-IDs for 1 extra hop
                $extraIds = [];
                foreach ($fetchedHeaders as $hdr) {
                    foreach ($this->extractHeaderIds($hdr) as $mid) {
                        if (!isset($knownMsgIds[$mid])) {
                            $extraIds[$mid] = $mid;
                        }
                    }
                }

                if (!empty($extraIds)) {
                    $matched2 = $this->searchFoldersByIds($searchFolders, $extraIds);
                    $this->fetchMissing($matched2, $matchedByFolder, $fetchedHeaders, $previewsByFolder);
                }
            }

            // Strict Subject fallback ONLY if no References/In-Reply-To existed and single item found
            if (count($fetchedHeaders) <= 1 && !$this->hasThreadHeaders($seedHeader)) {
                $fallback = $this->searchSubjectFallback($searchFolders, $seedHeader);
                if (!empty($fallback)) {
                    $this->fetchMissing($fallback, $matchedByFolder, $fetchedHeaders, $previewsByFolder);
                }
            }

            // Fetch Dovecot PREVIEW for seed folder if seed didn't go through fetchMissing
            if (!isset($previewsByFolder[$seedMbox][$seedUidInt])) {
                $seedPreview = $this->fetchPreviews($seedMbox, [$seedUidInt]);
                foreach ($seedPreview as $pUid => $pText) {
                    $previewsByFolder[$seedMbox][$pUid] = $pText;
                }
            }

            $records = $this->dedupAndSort($fetchedHeaders, $previewsByFolder, $special, $seedMbox, $seedUidInt);

            if (empty($records)) {
                return null;
            }

            // Only switch into conversation UI when >= 2 messages exist OR user explicitly opened a threaded item
            if (count($records) < 2) {
                return null;
            }

            $truncatedOlder = 0;
            if (count($records) > self::MAX_THREAD_MESSAGES) {
                $truncatedOlder = count($records) - self::MAX_THREAD_MESSAGES;
                $root = $records[0];
                $tail = array_slice($records, -(self::MAX_THREAD_MESSAGES - 1));
                $records = array_merge([$root], $tail);
            }

            $seedNormId = $this->normalizeMsgId($seedHeader->messageID ?? '');
            $activeId = $seedMbox . ':' . $seedUidInt;
            foreach ($records as $rec) {
                if ($rec['id'] === $activeId) {
                    break;
                }
                if ($seedNormId !== '' && $rec['norm_message_id'] === $seedNormId) {
                    $activeId = $rec['id'];
                    break;
                }
            }

            $lastIdx = count($records) - 1;
            $newestId = $records[$lastIdx]['id'];
            $hasUnread = false;

            foreach ($records as $idx => &$rec) {
                $isCurrent = ($rec['id'] === $activeId);
                $isLast = ($idx === $lastIdx);
                $isUnread = !$rec['flags']['seen'];
                if ($isUnread) {
                    $hasUnread = true;
                }
                $rec['is_current'] = $isCurrent;
                // Expand only the latest message, unread messages, or a directly selected non-root message
                $rec['is_expanded'] = ($isLast || $isUnread || ($isCurrent && $idx > 0));
                $rec['body_loaded'] = false;
                unset($rec['norm_message_id'], $rec['timestamp']);
            }
            unset($rec);

            $rawConvSubject = $this->decodeCleanSubject($seedHeader->subject ?? '');
            $convSubject = $this->stripReplyPrefixes($rawConvSubject);
            if ($convSubject === '') {
                $convSubject = $rawConvSubject;
            }
            $rootSeed = $records[0]['message_id'] ?: ($convSubject . ':' . $records[0]['date_iso']);

            return [
                'enabled' => true,
                'conversation_id' => sha1($rootSeed),
                'subject' => $convSubject !== '' ? $convSubject : $this->label('no_subject'),
                'current' => [
                    'id' => $activeId,
                    'mbox' => $seedMbox,
                    'uid' => (string) $seedUidInt,
                ],
                'newest_id' => $newestId,
                'has_unread' => $hasUnread,
                'total_count' => count($records) + $truncatedOlder,
                'truncated_older' => $truncatedOlder,
                'drafts_excluded' => ($seedMbox !== $draftsMbox),
                'messages' => array_values($records),
            ];
        } finally {
            if ($origFolder !== null && $origFolder !== '') {
                $this->storage->set_folder($origFolder);
            }
        }
    }

    /**
     * Enrich the visible mailbox page with cross-folder conversation counts,
     * Gmail participant summaries, single-line PREVIEW snippets, and Dovecot
     * tree-split corrections via SatekThreadGroupingPolicy (budget < 150ms/page).
     *
     * @param array<int, object> $headers Mutable list of rcube_message_header objects
     * @return array<string, array<string, mixed>> Map keyed by row UID (or "uid-folder")
     */
    public function enrichMessageList(string $mbox, array &$headers): array
    {
        if (empty($headers) || !$this->storage->check_connection()) {
            return [];
        }

        $origFolder = $this->storage->get_folder();
        try {
            $special = $this->detectSpecialFolders();
            $trashMbox = $special['trash'];
            $junkMbox = $special['junk'];
            $draftsMbox = $special['drafts'];
            $sentMbox = $special['sent'];
            $isNonConversationalFolder = ($mbox === ''
                || ($trashMbox !== '' && $mbox === $trashMbox)
                || ($junkMbox !== '' && $mbox === $junkMbox)
                || ($draftsMbox !== '' && $mbox === $draftsMbox));

            $uidsByFolder = [];
            $policyByIndex = [];
            $minTs = PHP_INT_MAX;
            $maxTs = 0;

            foreach ($headers as $idx => $h) {
                if (!is_object($h) || empty($h->uid) || empty($h->size)) {
                    continue;
                }
                $folder = (string) ($h->folder ?? $mbox);
                $uid = (int) $h->uid;
                $uidsByFolder[$folder][$uid] = $uid;
                $policy = $this->toPolicyArray($h);
                $policyByIndex[$idx] = $policy;
                if ($policy['timestamp'] > 0) {
                    $minTs = min($minTs, $policy['timestamp']);
                    $maxTs = max($maxTs, $policy['timestamp']);
                }
            }

            if (empty($policyByIndex)) {
                return [];
            }

            // 1. Single-batch Dovecot PREVIEW fetch per rendered folder (typically 1 roundtrip)
            $previewsByFolder = [];
            foreach ($uidsByFolder as $folder => $uidSet) {
                $batch = array_values($uidSet);
                if (count($batch) > 100) {
                    $batch = array_slice($batch, 0, 100);
                }
                $previewsByFolder[$folder] = $this->fetchPreviews($folder, $batch);
            }

            $selfEmails = $this->getSelfEmailSet();

            // 2. Audit Dovecot THREAD=REFS tree children and detach unrelated Subject-fallback merges
            $groups = [];
            $currentGroupIdx = -1;
            $hadVisibleChildren = [];
            $validChildCounts = [];
            $validUnreadCounts = [];
            $validFlaggedCounts = [];

            foreach ($headers as $idx => $h) {
                if (!isset($policyByIndex[$idx])) {
                    continue;
                }
                $depth = (int) ($h->depth ?? 0);
                $detached = false;

                if ($depth > 0 && $currentGroupIdx >= 0 && !$isNonConversationalFolder) {
                    $curGroup = $groups[$currentGroupIdx];
                    $rootIdx = $curGroup['root_idx'];
                    $hadVisibleChildren[$rootIdx] = true;

                    $linked = false;
                    foreach ($curGroup['indices'] as $memberIdx) {
                        $eval = SatekThreadGroupingPolicy::evaluatePair(
                            $policyByIndex[$memberIdx],
                            $policyByIndex[$idx],
                            $selfEmails,
                            self::SUBJECT_FALLBACK_DAYS
                        );
                        if (!empty($eval['merge'])) {
                            $linked = true;
                            break;
                        }
                    }

                    if ($linked) {
                        $validChildCounts[$rootIdx] = ($validChildCounts[$rootIdx] ?? 0) + 1;
                        $flags = array_change_key_case((array) ($h->flags ?? []), CASE_UPPER);
                        if (empty($flags['SEEN'])) {
                            $validUnreadCounts[$rootIdx] = ($validUnreadCounts[$rootIdx] ?? 0) + 1;
                        }
                        if (!empty($flags['FLAGGED'])) {
                            $validFlaggedCounts[$rootIdx] = ($validFlaggedCounts[$rootIdx] ?? 0) + 1;
                        }
                        $groups[$currentGroupIdx]['indices'][] = $idx;
                        continue;
                    }

                    // Detach false-merged child cleanly so Roundcube renders it as an independent root
                    $h->depth = 0;
                    $h->parent_uid = 0;
                    $detached = true;
                }

                $currentGroupIdx = count($groups);
                $groups[] = [
                    'root_idx' => $idx,
                    'indices' => [$idx],
                    'detached' => $detached,
                ];
            }

            // Recompute parent child counts ONLY for threads whose children were visible on this page
            foreach ($hadVisibleChildren as $rIdx => $_) {
                $rootHdr = $headers[$rIdx];
                $rootHdr->has_children = $validChildCounts[$rIdx] ?? 0;
                $rootHdr->unread_children = $validUnreadCounts[$rIdx] ?? 0;
                $rootHdr->flagged_children = $validFlaggedCounts[$rIdx] ?? 0;
            }

            // 3. One bounded batch peer-folder header lookup (INBOX <-> Sent) in <= 1 RTT
            $peerFolder = '';
            if (!$isNonConversationalFolder) {
                if ($sentMbox !== '' && $mbox === $sentMbox) {
                    $peerFolder = 'INBOX';
                } elseif ($sentMbox !== '' && $mbox !== $sentMbox) {
                    $peerFolder = $sentMbox;
                }
            }

            $peerHeaders = [];
            $peerPolicies = [];
            $peerPreviews = [];
            if ($peerFolder !== '' && $peerFolder !== $mbox && $minTs < PHP_INT_MAX) {
                $peerHeaders = $this->fetchRecentPeerHeaders($peerFolder, $minTs);
                foreach ($peerHeaders as $pUid => $pHdr) {
                    $peerPolicies[$pUid] = $this->toPolicyArray($pHdr);
                }
            }

            // 4. Match peer headers against each group in RAM and track newer peer previews
            $groupPeers = [];
            $newerPeerUids = [];

            foreach ($groups as $gIdx => $g) {
                $rIdx = $g['root_idx'];
                $groupMsgIds = [];
                $groupLatestTs = 0;

                foreach ($g['indices'] as $mIdx) {
                    $pol = $policyByIndex[$mIdx];
                    if ($pol['message_id'] !== '') {
                        $groupMsgIds[$pol['message_id']] = true;
                    }
                    $groupLatestTs = max($groupLatestTs, (int) $pol['timestamp']);
                }

                $matchedPeers = [];
                foreach ($peerPolicies as $pUid => $pPol) {
                    $pMid = $pPol['message_id'];
                    if ($pMid !== '' && isset($groupMsgIds[$pMid])) {
                        continue; // Copy of identical Message-ID already in current folder
                    }

                    $matched = false;
                    foreach ($g['indices'] as $mIdx) {
                        $eval = SatekThreadGroupingPolicy::evaluatePair(
                            $policyByIndex[$mIdx],
                            $pPol,
                            $selfEmails,
                            self::SUBJECT_FALLBACK_DAYS
                        );
                        if (!empty($eval['merge'])) {
                            $matched = true;
                            break;
                        }
                    }
                    if ($matched) {
                        $matchedPeers[$pUid] = $peerHeaders[$pUid];
                        if ($pPol['timestamp'] > $groupLatestTs) {
                            $newerPeerUids[$pUid] = $pUid;
                        }
                    }
                }
                $groupPeers[$gIdx] = $matchedPeers;
            }

            if (!empty($newerPeerUids) && $peerFolder !== '') {
                $fetchList = array_slice(array_values($newerPeerUids), 0, self::MAX_LIST_NEWER_PREVIEWS);
                $peerPreviews = $this->fetchPreviews($peerFolder, $fetchList);
            }

            // 5. Build clean map keyed cleanly by UID (and "uid-folder" for cross-folder search)
            $out = [];
            $isSentView = ($sentMbox !== '' && $mbox === $sentMbox);

            foreach ($groups as $gIdx => $g) {
                $rIdx = $g['root_idx'];
                $rootHdr = $headers[$rIdx];
                $rootFolder = (string) ($rootHdr->folder ?? $mbox);
                $visibleCount = count($g['indices']);
                $collapsedExtra = ($visibleCount === 1 && !empty($rootHdr->has_children)) ? (int) $rootHdr->has_children : 0;
                $peers = $groupPeers[$gIdx] ?? [];
                $totalCount = $visibleCount + $collapsedExtra + count($peers);

                // Assemble ordered participants across visible members + matched peers
                $timeline = [];
                foreach ($g['indices'] as $mIdx) {
                    $mh = $headers[$mIdx];
                    $mPol = $policyByIndex[$mIdx];
                    $timeline[] = [
                        'header' => $mh,
                        'mbox' => (string) ($mh->folder ?? $mbox),
                        'uid' => (int) $mh->uid,
                        'ts' => (int) $mPol['timestamp'],
                        'preview' => $previewsByFolder[(string) ($mh->folder ?? $mbox)][(int) $mh->uid] ?? '',
                    ];
                }
                foreach ($peers as $pUid => $pHdr) {
                    $timeline[] = [
                        'header' => $pHdr,
                        'mbox' => $peerFolder,
                        'uid' => (int) $pUid,
                        'ts' => (int) $peerPolicies[$pUid]['timestamp'],
                        'preview' => $peerPreviews[$pUid] ?? '',
                    ];
                }
                usort($timeline, static function ($a, $b) {
                    return $a['ts'] <=> $b['ts'];
                });

                $participantsText = $this->buildParticipantsSummary($timeline, $special, $isSentView);
                $latestItem = end($timeline);
                $latestSnippet = $this->cleanSnippet((string) ($latestItem['preview'] ?? ''));
                $latestHdr = $latestItem ? $latestItem['header'] : $rootHdr;
                $latestDateRaw = (string) ($latestHdr->date ?? $latestHdr->internaldate ?? '');
                $latestDateFormatted = $latestDateRaw !== '' ? $this->formatShortDate($latestDateRaw) : '';

                $threadHasAtt = false;
                foreach ($timeline as $tItem) {
                    if ($this->hasRealAttachments($tItem['header'])) {
                        $threadHasAtt = true;
                        break;
                    }
                }

                $rawRootSubj = $this->decodeCleanSubject((string) ($rootHdr->subject ?? ''));
                $subjectClean = '';
                if ($totalCount > 1 && $rawRootSubj !== '' && !preg_match('/^(?:fwd?|tr|trl):/iu', $rawRootSubj)) {
                    $stripped = SatekThreadGroupingPolicy::stripReplyPrefixes($rawRootSubj)['clean'];
                    if ($stripped !== '' && $stripped !== $rawRootSubj) {
                        $subjectClean = $stripped;
                    }
                }

                foreach ($g['indices'] as $pos => $mIdx) {
                    $mh = $headers[$mIdx];
                    $mFolder = (string) ($mh->folder ?? $mbox);
                    $mUid = (int) $mh->uid;
                    $ownRaw = (string) ($previewsByFolder[$mFolder][$mUid] ?? '');
                    $ownSnippet = $this->cleanSnippet($ownRaw);

                    // Root row represents the consolidated Gmail conversation (latest snippet, date, attachment flag)
                    $rowSnippet = ($pos === 0 && $latestSnippet !== '') ? $latestSnippet : $ownSnippet;

                    $entry = [
                        'snippet' => $rowSnippet,
                        'total_count' => $pos === 0 ? $totalCount : 1,
                        'participants_text' => $pos === 0 ? $participantsText : '',
                        'latest_date' => ($pos === 0 && $totalCount > 1) ? $latestDateFormatted : '',
                        'subject_clean' => ($pos === 0) ? $subjectClean : '',
                        'has_attachments' => ($pos === 0) ? $threadHasAtt : $this->hasRealAttachments($mh),
                        'has_peer_replies' => ($pos === 0 && !empty($peers)),
                        'detached' => ($pos === 0 && !empty($g['detached'])),
                    ];

                    if ($mFolder === $mbox) {
                        $out[(string) $mUid] = $entry;
                    }
                    $out[$mUid . '-' . $mFolder] = $entry;
                }
            }

            return $out;
        } finally {
            if ($origFolder !== null && $origFolder !== '') {
                $this->storage->set_folder($origFolder);
            }
        }
    }

    /**
     * Fetch up to MAX_LIST_PEER_UIDS recent headers from counterpart folder (INBOX <-> Sent).
     *
     * @return array<int, object> Keyed by UID
     */
    private function fetchRecentPeerHeaders(string $peerFolder, int $minPageTs): array
    {
        $conn = $this->storage->conn;
        $sinceTs = max(86400, $minPageTs - (self::SUBJECT_FALLBACK_DAYS * 86400));
        $criteria = 'SINCE ' . gmdate('d-M-Y', $sinceTs);
        if ($this->rc->config->get('skip_deleted')) {
            $criteria = 'UNDELETED ' . $criteria;
        }

        $res = $conn->search($peerFolder, $criteria, true);
        if (!$res || $res->is_error() || $res->is_empty()) {
            return [];
        }

        $uids = array_map('intval', $res->get());
        sort($uids, SORT_NUMERIC);
        if (count($uids) > self::MAX_LIST_PEER_UIDS) {
            $uids = array_slice($uids, -self::MAX_LIST_PEER_UIDS);
        }

        $fetchHdrs = array_merge(['MESSAGE-ID', 'IN-REPLY-TO', 'REFERENCES'], SatekThreadGroupingPolicy::EXTRA_FETCH_HEADERS);
        $hdrs = $conn->fetchHeaders($peerFolder, $uids, true, false, $fetchHdrs);
        if (!is_array($hdrs)) {
            return [];
        }

        $out = [];
        foreach ($hdrs as $h) {
            if (!empty($h->uid)) {
                $h->folder = $peerFolder;
                $out[(int) $h->uid] = $h;
            }
        }
        return $out;
    }

    /**
     * Build concise Gmail-style participant summary (e.g. "Hiếu Trần Mạnh, tôi").
     */
    private function buildParticipantsSummary(array $timeline, array $special, bool $isSentView): string
    {
        $labels = [];
        $meLabel = $this->label('me');

        foreach ($timeline as $item) {
            $h = $item['header'];
            $mbox = (string) ($item['mbox'] ?? '');
            $charset = !empty($h->charset) ? $h->charset : RCUBE_CHARSET;

            // In Sent folder single-message rows without INBOX replies, show external recipients (To)
            if ($isSentView && $mbox === ($special['sent'] ?? '') && count($timeline) === 1) {
                $recips = $this->formatRecipientSummary((string) ($h->to ?? ''), $charset);
                if (!empty($recips)) {
                    $firstName = trim((string) ($recips[0]['name'] ?? $recips[0]['email'] ?? ''));
                    if ($firstName !== '') {
                        $labels['ext:' . strtolower($firstName)] = $firstName;
                        continue;
                    }
                }
            }

            $fromList = rcube_mime::decode_address_list((string) ($h->from ?? ''), 3, true, $charset);
            $sender = reset($fromList);
            $email = rcube_utils::idn_to_utf8((string) ($sender['mailto'] ?? ''));
            $name = trim((string) ($sender['name'] ?? ''));

            if ($this->isSelfSender($email, $mbox, $special)) {
                $key = '__self__';
                $display = $meLabel;
            } else {
                $display = $name !== '' ? $name : ($email !== '' ? $email : '');
                if ($display === '') {
                    continue;
                }
                $key = 'peer:' . strtolower($email !== '' ? $email : $display);
            }
            $labels[$key] = $display;
        }

        $vals = array_values($labels);
        if (empty($vals)) {
            return '';
        }
        if (count($vals) <= 3) {
            return implode(', ', $vals);
        }
        return $vals[0] . ', .., ' . end($vals);
    }

    /**
     * Resolve user's real Sent / Drafts / Archive / Trash / Junk folder names.
     */
    private function detectSpecialFolders(): array
    {
        $special = (array) $this->storage->get_special_folders(true);

        $sent = (string) ($special['sent'] ?? $this->rc->config->get('sent_mbox') ?? '');
        $drafts = (string) ($special['drafts'] ?? $this->rc->config->get('drafts_mbox') ?? '');
        $archive = (string) ($special['archive'] ?? $this->rc->config->get('archive_mbox') ?? '');
        $trash = (string) ($special['trash'] ?? $this->rc->config->get('trash_mbox') ?? '');
        $junk = (string) ($special['junk'] ?? $this->rc->config->get('junk_mbox') ?? '');

        if ($sent === '' || $drafts === '') {
            $delim = $this->storage->get_hierarchy_delimiter();
            $list = (array) $this->storage->list_folders_subscribed('', '*', 'mail');
            foreach ($list as $f) {
                $short = strtoupper(str_contains($f, $delim) ? substr(strrchr($f, $delim), 1) : $f);
                if ($sent === '' && ($short === 'SENT' || $short === 'SENT ITEMS' || $short === 'SENT MESSAGES')) {
                    $sent = $f;
                } elseif ($drafts === '' && ($short === 'DRAFTS' || $short === 'DRAFT')) {
                    $drafts = $f;
                } elseif ($archive === '' && $short === 'ARCHIVE') {
                    $archive = $f;
                } elseif ($trash === '' && $short === 'TRASH') {
                    $trash = $f;
                } elseif ($junk === '' && ($short === 'JUNK' || $short === 'SPAM')) {
                    $junk = $f;
                }
            }
        }

        return [
            'inbox' => 'INBOX',
            'sent' => $sent,
            'drafts' => $drafts,
            'archive' => $archive,
            'trash' => $trash,
            'junk' => $junk,
        ];
    }

    /**
     * Determine folders to search. By policy, Drafts is excluded from INBOX <-> Sent stacks.
     */
    private function buildSearchFolders(array $special, string $seedMbox): array
    {
        $folders = [];
        $candidates = ['INBOX', $special['sent']];

        if ($special['archive'] !== '' && $seedMbox === $special['archive']) {
            $candidates[] = $special['archive'];
        }

        // If user opens a message in a custom folder (not Trash/Junk/Drafts), keep it in search too
        if (
            $seedMbox !== ''
            && $seedMbox !== $special['drafts']
            && $seedMbox !== $special['trash']
            && $seedMbox !== $special['junk']
        ) {
            $candidates[] = $seedMbox;
        }

        foreach ($candidates as $f) {
            if ($f !== '' && !in_array($f, $folders, true)) {
                $folders[] = $f;
            }
        }

        return $folders;
    }

    /**
     * Query each target folder via binary IMAP OR tree for Message-ID / References / In-Reply-To.
     */
    private function searchFoldersByIds(array $folders, array $msgIds): array
    {
        $terms = $this->prioritizeSearchTerms(array_values($msgIds), self::MAX_SEARCH_TERMS);
        if (empty($terms)) {
            return [];
        }

        $clauses = [];
        foreach ($terms as $id) {
            $q = $this->escapeImapSearchLiteral($id);
            $clauses[] = "OR HEADER Message-ID {$q} OR HEADER References {$q} HEADER In-Reply-To {$q}";
        }

        $criteria = $this->joinOrClauses($clauses);
        if ($this->rc->config->get('skip_deleted')) {
            $criteria = 'UNDELETED ' . $criteria;
        }

        $conn = $this->storage->conn;
        $out = [];

        foreach ($folders as $folder) {
            $res = $conn->search($folder, $criteria, true);
            if ($res && !$res->is_error() && !$res->is_empty()) {
                $out[$folder] = array_map('intval', $res->get());
            }
        }

        return $out;
    }

    /**
     * Strict fallback for legacy mail lacking References / In-Reply-To headers.
     * Filtered by pure SatekThreadGroupingPolicy so automated alerts / OTP /
     * mismatched X-Entity-Ref-ID / self-only sender bridges never false-merge.
     */
    private function searchSubjectFallback(array $folders, object $seedHeader): array
    {
        $selfEmails = $this->getSelfEmailSet();
        $seedPolicy = $this->toPolicyArray($seedHeader);

        $elig = SatekThreadGroupingPolicy::isSubjectFallbackEligible($seedPolicy, $selfEmails);
        if (!$elig['eligible']) {
            return [];
        }

        $normSubj = SatekThreadGroupingPolicy::normalizeSubject($seedPolicy['subject']);
        $seedTs = (int) $seedPolicy['timestamp'];
        if ($seedTs <= 0) {
            return [];
        }

        // Use an ASCII substring if non-ASCII to avoid CHARSET rejection while still narrowing server-side
        $subjAscii = preg_replace('/[^\x20-\x7E]/', ' ', $normSubj);
        $subjAscii = trim(preg_replace('/\s+/', ' ', (string) $subjAscii));
        $since = gmdate('d-M-Y', $seedTs - (self::SUBJECT_FALLBACK_DAYS * 86400));
        $before = gmdate('d-M-Y', $seedTs + ((self::SUBJECT_FALLBACK_DAYS + 1) * 86400));

        $criteria = "SINCE {$since} BEFORE {$before}";
        if (strlen($subjAscii) >= 6) {
            $criteria .= ' HEADER Subject ' . $this->escapeImapSearchLiteral(substr($subjAscii, 0, 64));
        }
        if ($this->rc->config->get('skip_deleted')) {
            $criteria = 'UNDELETED ' . $criteria;
        }

        $conn = $this->storage->conn;
        $verified = [];
        $fetchHdrs = array_merge(['MESSAGE-ID', 'IN-REPLY-TO', 'REFERENCES'], SatekThreadGroupingPolicy::EXTRA_FETCH_HEADERS);

        foreach ($folders as $folder) {
            $res = $conn->search($folder, $criteria, true);
            if (!$res || $res->is_error() || $res->is_empty()) {
                continue;
            }
            $uids = array_slice(array_map('intval', $res->get()), -40);
            $hdrs = $conn->fetchHeaders($folder, $uids, true, false, $fetchHdrs);
            if (!is_array($hdrs)) {
                continue;
            }

            foreach ($hdrs as $h) {
                $candPolicy = $this->toPolicyArray($h);
                $decision = SatekThreadGroupingPolicy::canLinkBySubjectFallback(
                    $seedPolicy,
                    $candPolicy,
                    $selfEmails,
                    self::SUBJECT_FALLBACK_DAYS
                );
                if (!empty($decision['merge'])) {
                    $verified[$folder][(int) $h->uid] = (int) $h->uid;
                }
            }
        }

        return $verified;
    }

    /**
     * Fetch missing header metadata + BODYSTRUCTURE + Dovecot PREVIEW per folder.
     */
    private function fetchMissing(array $uidsByFolder, array &$seenByFolder, array &$fetchedHeaders, array &$previewsByFolder): void
    {
        $conn = $this->storage->conn;
        $fetchHdrs = array_merge(['MESSAGE-ID', 'IN-REPLY-TO', 'REFERENCES'], SatekThreadGroupingPolicy::EXTRA_FETCH_HEADERS);

        foreach ($uidsByFolder as $folder => $uids) {
            $missing = [];
            foreach ($uids as $uid) {
                $uid = (int) $uid;
                if ($uid > 0 && !isset($seenByFolder[$folder][$uid])) {
                    $missing[] = $uid;
                    $seenByFolder[$folder][$uid] = $uid;
                }
            }

            if (empty($missing)) {
                continue;
            }

            // Cap batch per folder safely to keep RTT bounded
            if (count($missing) > 100) {
                sort($missing, SORT_NUMERIC);
                $missing = array_slice($missing, -100);
            }

            $hdrs = $conn->fetchHeaders($folder, $missing, true, true, $fetchHdrs);
            if (is_array($hdrs)) {
                foreach ($hdrs as $h) {
                    if (!empty($h->uid)) {
                        $h->folder = $folder;
                        $fetchedHeaders[$folder . ':' . (int) $h->uid] = $h;
                    }
                }
            }

            $previews = $this->fetchPreviews($folder, $missing);
            foreach ($previews as $pUid => $pText) {
                $previewsByFolder[$folder][$pUid] = $pText;
            }
        }
    }

    /**
     * Fetch Dovecot PREVIEW snippets using public rcube_imap_generic::execute() + tokenizeResponse().
     */
    private function fetchPreviews(string $folder, array $uids): array
    {
        if (empty($uids) || !$this->storage->get_capability('PREVIEW')) {
            return [];
        }

        $conn = $this->storage->conn;
        if (!$conn->select($folder)) {
            return [];
        }

        $set = $conn->compressMessageSet($uids);
        if ($set === '' || $set === 'INVALID') {
            return [];
        }

        [$code, $raw] = $conn->execute('UID FETCH', [$set, ['UID', 'PREVIEW']]);
        if ($code !== rcube_imap_generic::ERROR_OK || !is_string($raw) || $raw === '') {
            return [];
        }

        $out = [];
        $offset = 0;
        $len = strlen($raw);

        while ($offset < $len && preg_match('/^\* \d+ FETCH \(/mi', $raw, $m, PREG_OFFSET_CAPTURE, $offset)) {
            $start = $m[0][1] + strlen($m[0][0]) - 1; // position at '('
            $chunk = substr($raw, $start);
            $consumedLen = strlen($chunk);
            $tokens = rcube_imap_generic::tokenizeResponse($chunk, 1);
            $consumed = $consumedLen - strlen($chunk);
            $offset = $start + max(1, $consumed);

            if (!is_array($tokens)) {
                continue;
            }

            $uid = 0;
            $preview = null;
            $cnt = count($tokens);
            for ($i = 0; $i + 1 < $cnt; $i += 2) {
                $k = strtoupper((string) $tokens[$i]);
                if ($k === 'UID') {
                    $uid = (int) $tokens[$i + 1];
                } elseif ($k === 'PREVIEW' && is_string($tokens[$i + 1])) {
                    $preview = $tokens[$i + 1];
                }
            }

            if ($uid > 0 && $preview !== null) {
                $out[$uid] = $this->cleanSnippet($preview);
            }
        }

        return $out;
    }

    public function resolveSingleRecord(string $mbox, int $uid, ?string $previewFallback = null): ?array
    {
        if ($mbox === '' || $uid <= 0 || !$this->storage->check_connection()) {
            return null;
        }
        $origFolder = $this->storage->get_folder();
        try {
            $special = $this->detectSpecialFolders();
            $fetchedHeaders = [];
            $previewsByFolder = [];
            $conn = $this->storage->conn;
            $hdrs = $conn->fetchHeaders($mbox, [$uid], true, true, ['MESSAGE-ID', 'IN-REPLY-TO', 'REFERENCES']);
            if (!is_array($hdrs) || empty($hdrs)) {
                return null;
            }
            foreach ($hdrs as $h) {
                if (!empty($h->uid)) {
                    $h->folder = $mbox;
                    $fetchedHeaders[$mbox . ':' . (int) $h->uid] = $h;
                }
            }
            $previews = $this->fetchPreviews($mbox, [$uid]);
            if (!empty($previews[$uid])) {
                $previewsByFolder[$mbox][$uid] = $previews[$uid];
            } elseif ($previewFallback !== null && $previewFallback !== '') {
                $previewsByFolder[$mbox][$uid] = $previewFallback;
            }

            $records = $this->dedupAndSort($fetchedHeaders, $previewsByFolder, $special, $mbox, $uid);
            if (empty($records)) {
                return null;
            }
            $rec = $records[0];
            $rec['is_current'] = false;
            $rec['is_expanded'] = true;
            $rec['body_loaded'] = true;
            unset($rec['norm_message_id'], $rec['timestamp']);
            return $rec;
        } finally {
            if ($origFolder !== null && $origFolder !== '') {
                $this->storage->set_folder($origFolder);
            }
        }
    }

    public function publicInitials(string $name, string $email): string
    {
        return $this->computeInitials($name, $email);
    }

    public function publicAvatarHue(string $seed): int
    {
        return $this->computeAvatarHue($seed);
    }

    /**
     * Compute role-aware avatar metadata separating "self" (my identities) from external peers.
     */
    public function publicAvatarProfile(string $email, string $name, string $mbox = '', ?array $special = null): array
    {
        $spec = $special ?? $this->detectSpecialFolders();
        $isSelf = $this->isSelfSender($email, $mbox, $spec);
        if ($isSelf) {
            return [
                'is_self' => true,
                'palette' => 'self',
                'hue' => 168,
            ];
        }

        $seed = $email !== '' ? $email : $name;
        [$palette, $hue] = $this->computePeerPalette($seed);
        return [
            'is_self' => false,
            'palette' => $palette,
            'hue' => $hue,
        ];
    }

    public function isSelfSender(string $fromEmail, string $mbox = '', array $special = []): bool
    {
        $selfSet = $this->getSelfEmailSet();
        $clean = strtolower(trim($fromEmail));
        if ($clean !== '') {
            if (isset($selfSet[$clean])) {
                return true;
            }
            $utf8 = strtolower(trim((string) rcube_utils::idn_to_utf8($clean)));
            $ascii = strtolower(trim((string) rcube_utils::idn_to_ascii($clean)));
            if (($utf8 !== '' && isset($selfSet[$utf8])) || ($ascii !== '' && isset($selfSet[$ascii]))) {
                return true;
            }
            return false;
        }

        if ($mbox !== '') {
            if ($mbox === ($special['sent'] ?? '') || $mbox === ($special['drafts'] ?? '')) {
                return true;
            }
        }

        return false;
    }

    /**
     * Deduplicate messages sharing the same Message-ID and sort chronologically ASC.
     */
    private function dedupAndSort(
        array $fetchedHeaders,
        array $previewsByFolder,
        array $special,
        string $seedMbox,
        int $seedUid
    ): array {
        $groups = [];
        $uniqueIdx = 0;

        foreach ($fetchedHeaders as $h) {
            $mbox = (string) ($h->folder ?? '');
            $uid = (int) ($h->uid ?? 0);
            if ($mbox === '' || $uid <= 0) {
                continue;
            }
            if (!empty($h->flags['DELETED']) && $this->rc->config->get('skip_deleted')) {
                continue;
            }

            $normId = $this->normalizeMsgId($h->messageID ?? '');
            $groupKey = $normId !== '' ? 'mid:' . $normId : 'uid:' . $mbox . ':' . $uid . ':' . (++$uniqueIdx);

            $prio = $this->folderPriority($mbox, $special, $seedMbox, $seedUid, $uid);
            $preview = $previewsByFolder[$mbox][$uid] ?? '';

            $entry = [
                'mbox' => $mbox,
                'uid' => $uid,
                'prio' => $prio,
                'header' => $h,
                'norm_id' => $normId,
                'preview' => $preview,
            ];

            $groups[$groupKey][] = $entry;
        }

        $records = [];

        foreach ($groups as $items) {
            usort($items, static function ($a, $b) {
                if ($a['prio'] !== $b['prio']) {
                    return $b['prio'] <=> $a['prio'];
                }
                return $a['uid'] <=> $b['uid'];
            });

            $primary = $items[0];
            $h = $primary['header'];
            $mbox = $primary['mbox'];
            $uid = $primary['uid'];

            // Merge folder labels from all copies sharing Message-ID
            $folderBadges = [];
            $seenBadges = [];
            $duplicates = [];
            $snippet = $primary['preview'];

            foreach ($items as $item) {
                if ($snippet === '' && $item['preview'] !== '') {
                    $snippet = $item['preview'];
                }
                $badge = $this->formatFolderBadge($item['mbox'], $special);
                if (!isset($seenBadges[$badge['type'] . ':' . $badge['label']])) {
                    $seenBadges[$badge['type'] . ':' . $badge['label']] = true;
                    $folderBadges[] = $badge;
                }
                if ($item['mbox'] !== $mbox || $item['uid'] !== $uid) {
                    $duplicates[] = ['mbox' => $item['mbox'], 'uid' => (string) $item['uid']];
                }
            }

            $charset = !empty($h->charset) ? $h->charset : RCUBE_CHARSET;
            $fromList = rcube_mime::decode_address_list($h->from ?? '', 1, true, $charset);
            $fromItem = is_array($fromList) && !empty($fromList) ? reset($fromList) : [];
            $fromEmail = (string) ($fromItem['mailto'] ?? '');
            $fromName = trim((string) ($fromItem['name'] ?? ''));
            if ($fromName === '') {
                $fromName = $fromEmail !== '' ? $fromEmail : 'Unknown';
            }

            $toList = $this->formatRecipientSummary($h->to ?? '', $charset);
            $ccList = $this->formatRecipientSummary($h->cc ?? '', $charset);

            $rawDate = $h->date ?? $h->internaldate ?? '';
            $ts = (int) ($h->timestamp ?? rcube_utils::strtotime($rawDate));
            if ($ts <= 0 && !empty($h->internaldate)) {
                $ts = (int) rcube_utils::strtotime($h->internaldate);
            }

            $flags = is_array($h->flags) ? array_change_key_case($h->flags, CASE_UPPER) : [];
            $isDraft = ($mbox === $special['drafts']) || !empty($flags['DRAFT']);
            $avProfile = $this->publicAvatarProfile($fromEmail, $fromName, $mbox, $special);

            $records[] = [
                'id' => $mbox . ':' . $uid,
                'mbox' => $mbox,
                'uid' => (string) $uid,
                'folder_labels' => $folderBadges,
                'duplicates' => $duplicates,
                'message_id' => $primary['norm_id'] !== '' ? '<' . $primary['norm_id'] . '>' : '',
                'norm_message_id' => $primary['norm_id'],
                'from' => [
                    'name' => $fromName,
                    'email' => rcube_utils::idn_to_utf8($fromEmail),
                    'initials' => $this->computeInitials($fromName, $fromEmail),
                    'hue' => $avProfile['hue'],
                    'is_self' => $avProfile['is_self'],
                    'palette' => $avProfile['palette'],
                ],
                'to' => $toList,
                'cc' => $ccList,
                'timestamp' => $ts,
                'date_iso' => $ts > 0 ? date('c', $ts) : '',
                'date_short' => $this->formatShortDate($rawDate ?: ($h->internaldate ?? '')),
                'date_full' => $this->rc->format_date($rawDate ?: ($h->internaldate ?? ''), $this->rc->config->get('date_long', 'x')),
                'snippet' => $snippet,
                'flags' => [
                    'seen' => !empty($flags['SEEN']),
                    'flagged' => !empty($flags['FLAGGED']),
                    'answered' => !empty($flags['ANSWERED']),
                    'draft' => $isDraft,
                ],
                'has_attachments' => $this->hasRealAttachments($h),
            ];
        }

        usort($records, static function ($a, $b) {
            if ($a['timestamp'] !== $b['timestamp']) {
                return $a['timestamp'] <=> $b['timestamp'];
            }
            return strcmp($a['id'], $b['id']);
        });

        return $records;
    }

    /**
     * Clean raw Dovecot PREVIEW (which may contain raw HTML & quoted reply blocks like in Drafts UID 9).
     */
    private function cleanSnippet(string $raw): string
    {
        $text = preg_replace('/<\s*br\s*\/?\s*>/i', ' ', $raw);
        $text = preg_replace('/<\/\s*(p|div|li|tr|blockquote)\s*>/i', ' ', (string) $text);
        $text = strip_tags((string) $text);
        $text = html_entity_decode($text, ENT_QUOTES | ENT_HTML5, 'UTF-8');

        // Cut localized reply quote markers before normalizing newlines (including truncated Dovecot preview prefixes)
        $cutPatterns = [
            '/(?:^|\s)Vào\s+ngày\s+\d{4}-\d{2}-\d{2}\s+\d{1,2}:\d{2}.*?(?:viết\s*:|$)/iu',
            '/(?:^|\s)On\s+(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),?\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2},?\s+\d{4}\b.*$/i',
            '/(?:^|\s)On\s+(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[^\n]{5,120}?wrote\s*:/i',
            '/(?:^|\s)-{3,}\s*(?:Original Message|Forwarded message)\s*-{3,}/i',
            '/(?:^|\s)--\s+\S/u',
        ];
        foreach ($cutPatterns as $pat) {
            $split = preg_split($pat, $text, 2);
            if (is_array($split) && count($split) > 1 && trim($split[0]) !== '') {
                $text = $split[0];
            }
        }

        $text = preg_replace('/\s+/u', ' ', trim($text));
        if ($text === '') {
            return '';
        }

        return mb_strimwidth($text, 0, 128, '...', 'UTF-8');
    }

    private function extractHeaderIds(object $header): array
    {
        $ids = [];
        $sources = [
            (string) ($header->references ?? ''),
            (string) ($header->in_reply_to ?? ''),
            (string) ($header->others['in-reply-to'] ?? ''),
            (string) ($header->messageID ?? ''),
        ];

        foreach ($sources as $raw) {
            if ($raw === '' || str_starts_with($raw, 'mid:')) {
                continue;
            }
            if (preg_match_all('/<?([A-Za-z0-9.!#$%&\'*+\/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z0-9-]+)>?/', $raw, $m)) {
                foreach ($m[1] as $match) {
                    $norm = strtolower(trim($match));
                    if ($norm !== '' && strlen($norm) <= 240) {
                        $ids[$norm] = $norm;
                    }
                }
            }
        }

        return $ids;
    }

    private function hasThreadHeaders(object $header): bool
    {
        return SatekThreadGroupingPolicy::hasThreadHeaders($this->toPolicyArray($header));
    }

    private function normalizeMsgId(string $raw): string
    {
        return SatekThreadGroupingPolicy::normalizeMsgId($raw);
    }

    private function prioritizeSearchTerms(array $ids, int $limit): array
    {
        $total = count($ids);
        if ($total <= $limit) {
            return $ids;
        }
        // Keep root, immediate neighbors, and seed message IDs for widest reach
        $head = array_slice($ids, 0, 3);
        $tail = array_slice($ids, -($limit - 3));
        return array_values(array_unique(array_merge($head, $tail)));
    }

    private function joinOrClauses(array $clauses): string
    {
        $count = count($clauses);
        if ($count === 1) {
            return $clauses[0];
        }
        $res = array_shift($clauses);
        foreach ($clauses as $clause) {
            $res = 'OR (' . $res . ') (' . $clause . ')';
        }
        return $res;
    }

    private function escapeImapSearchLiteral(string $val): string
    {
        $clean = preg_replace('/[\r\n"\x00-\x1F]+/', '', $val);
        return '"' . $clean . '"';
    }

    private function decodeCleanSubject(string $raw): string
    {
        $subj = trim(rcube_mime::decode_header($raw));
        return preg_replace('/\s+/u', ' ', $subj) ?? '';
    }

    private function stripReplyPrefixes(string $subj): string
    {
        return SatekThreadGroupingPolicy::stripReplyPrefixes($subj)['clean'];
    }

    private function normalizeSubject(string $raw): string
    {
        return SatekThreadGroupingPolicy::normalizeSubject($this->decodeCleanSubject($raw));
    }

    private function extractParticipantEmails(object $header): array
    {
        $charset = !empty($header->charset) ? $header->charset : RCUBE_CHARSET;
        $emails = [];
        foreach ([$header->from ?? '', $header->to ?? '', $header->cc ?? ''] as $raw) {
            foreach ($this->extractAddressesByField((string) $raw, $charset) as $addr) {
                $emails[$addr] = $addr;
            }
        }
        return array_values($emails);
    }

    private function extractAddressesByField(string $raw, string $charset): array
    {
        if (trim($raw) === '') {
            return [];
        }
        $emails = [];
        $list = rcube_mime::decode_address_list($raw, 20, true, $charset);
        foreach ((array) $list as $item) {
            $addr = strtolower(trim((string) ($item['mailto'] ?? '')));
            if ($addr !== '') {
                $emails[$addr] = $addr;
            }
        }
        return array_values($emails);
    }

    private function extractMsgIdList(array $sources): array
    {
        $out = [];
        foreach ($sources as $raw) {
            $raw = (string) $raw;
            if ($raw === '' || str_starts_with($raw, 'mid:')) {
                continue;
            }
            if (preg_match_all('/<?([A-Za-z0-9.!#$%&\'*+\/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z0-9-]+)>?/', $raw, $m)) {
                foreach ($m[1] as $match) {
                    $norm = SatekThreadGroupingPolicy::normalizeMsgId($match);
                    if ($norm !== '' && strlen($norm) <= 240) {
                        $out[$norm] = $norm;
                    }
                }
            }
        }
        return array_values($out);
    }

    /**
     * Convert a Roundcube rcube_message_header into the pure array contract
     * consumed by SatekThreadGroupingPolicy.
     */
    private function toPolicyArray(object $header): array
    {
        $charset = !empty($header->charset) ? $header->charset : RCUBE_CHARSET;
        $others = is_array($header->others ?? null) ? $header->others : [];
        $ts = (int) ($header->timestamp ?? rcube_utils::strtotime((string) ($header->date ?? $header->internaldate ?? '')));

        return [
            'subject' => $this->decodeCleanSubject((string) ($header->subject ?? '')),
            'from_emails' => $this->extractAddressesByField((string) ($header->from ?? ''), $charset),
            'to_emails' => $this->extractAddressesByField((string) ($header->to ?? ''), $charset),
            'cc_emails' => $this->extractAddressesByField((string) ($header->cc ?? ''), $charset),
            'message_id' => SatekThreadGroupingPolicy::normalizeMsgId((string) ($header->messageID ?? '')),
            'in_reply_to' => $this->extractMsgIdList([
                $header->in_reply_to ?? '',
                $others['in-reply-to'] ?? '',
            ]),
            'references' => $this->extractMsgIdList([
                $header->references ?? '',
                $others['references'] ?? '',
            ]),
            'timestamp' => $ts,
            'mbox' => (string) ($header->folder ?? ''),
            'others' => $others,
        ];
    }

    private function formatRecipientSummary(string $raw, string $charset): array
    {
        if (trim($raw) === '') {
            return [];
        }
        $out = [];
        $list = rcube_mime::decode_address_list($raw, 10, true, $charset);
        foreach ((array) $list as $item) {
            $email = rcube_utils::idn_to_utf8((string) ($item['mailto'] ?? ''));
            $name = trim((string) ($item['name'] ?? ''));
            if ($email === '' && $name === '') {
                continue;
            }
            $out[] = [
                'name' => $name !== '' ? $name : $email,
                'email' => $email,
            ];
        }
        return $out;
    }

    private function folderPriority(string $mbox, array $special, string $seedMbox, int $seedUid, int $uid): int
    {
        if ($mbox === $seedMbox && $uid === $seedUid) {
            return 100;
        }
        if ($mbox === 'INBOX') {
            return 80;
        }
        if ($special['archive'] !== '' && $mbox === $special['archive']) {
            return 70;
        }
        if ($special['sent'] !== '' && $mbox === $special['sent']) {
            return 60;
        }
        if ($special['drafts'] !== '' && $mbox === $special['drafts']) {
            return 40;
        }
        return 50;
    }

    private function formatFolderBadge(string $mbox, array $special): array
    {
        if ($mbox === 'INBOX') {
            return ['mbox' => $mbox, 'label' => $this->label('folder_inbox'), 'type' => 'inbox'];
        }
        if ($special['sent'] !== '' && $mbox === $special['sent']) {
            return ['mbox' => $mbox, 'label' => $this->label('folder_sent'), 'type' => 'sent'];
        }
        if ($special['drafts'] !== '' && $mbox === $special['drafts']) {
            return ['mbox' => $mbox, 'label' => $this->label('folder_drafts'), 'type' => 'drafts'];
        }
        if ($special['archive'] !== '' && $mbox === $special['archive']) {
            return ['mbox' => $mbox, 'label' => $this->label('folder_archive'), 'type' => 'archive'];
        }
        return ['mbox' => $mbox, 'label' => $mbox, 'type' => 'custom'];
    }

    private function hasRealAttachments(object $header): bool
    {
        if (!empty($header->bodystructure) && is_array($header->bodystructure)) {
            return $this->scanBodystructureForAttachment($header->bodystructure);
        }
        $ctype = strtolower((string) ($header->ctype ?? ''));
        return str_starts_with($ctype, 'multipart/mixed');
    }

    private function scanBodystructureForAttachment(array $node): bool
    {
        // Multipart container: [part1_array, part2_array, ..., "subtype", params_array, ...]
        if (isset($node[0]) && is_array($node[0])) {
            foreach ($node as $child) {
                if (!is_array($child)) {
                    // Subtype string marks end of child parts; trailing arrays are parameters (boundary, etc.)
                    break;
                }
                if ($this->scanBodystructureForAttachment($child)) {
                    return true;
                }
            }
            return false;
        }

        // Leaf part per RFC 3501 requires >= 7 elements: [type, subtype, params, id, desc, encoding, size, ...]
        if (count($node) < 7 || !is_string($node[0]) || !is_string($node[1])) {
            return false;
        }

        $primary = strtolower($node[0]);
        $secondary = strtolower($node[1]);
        $cid = isset($node[3]) && is_string($node[3]) ? trim($node[3]) : '';
        $disp = '';

        for ($i = 7; $i < count($node); $i++) {
            if (is_array($node[$i]) && isset($node[$i][0]) && is_string($node[$i][0])) {
                $upper = strtoupper($node[$i][0]);
                if ($upper === 'ATTACHMENT' || $upper === 'INLINE') {
                    $disp = $upper;
                    break;
                }
            }
        }

        if ($disp === 'ATTACHMENT') {
            return true;
        }
        if ($primary !== 'text' && $primary !== 'multipart' && $cid === '' && !($primary === 'application' && $secondary === 'pgp-signature')) {
            return true;
        }

        return false;
    }

    private function formatShortDate(string $raw): string
    {
        if ($raw === '') {
            return '';
        }
        return $this->rc->format_date($raw);
    }

    private function computeInitials(string $name, string $email): string
    {
        $src = trim($name, " \t\n\r\0\x0B\"'<>()");
        if ($src === '' || str_contains($src, '@')) {
            $src = trim((string) strtok($email !== '' ? $email : $src, '@'), " \t\n\r\0\x0B\"'<>()");
        }
        $parts = preg_split('/[\s._-]+/u', $src, -1, PREG_SPLIT_NO_EMPTY);
        if (empty($parts)) {
            return '?';
        }
        return mb_strtoupper(mb_substr($parts[0], 0, 1, 'UTF-8'), 'UTF-8');
    }

    private function computeAvatarHue(string $seed): int
    {
        [, $hue] = $this->computePeerPalette($seed);
        return $hue;
    }

    /**
     * Map external senders to 6 maximally-separated RUI tokens (never colliding with Brand or each other).
     *
     * @return array{0: string, 1: int}
     */
    private function computePeerPalette(string $seed): array
    {
        $slots = [
            ['cobalt', 220],
            ['violet', 262],
            ['crimson', 346],
            ['slate', 212],
            ['plum', 295],
            ['accent', 42],
        ];
        $hash = crc32(strtolower(trim($seed)));
        return $slots[abs($hash) % count($slots)];
    }

    /**
     * Collect normalized lowercase addresses belonging to the current Roundcube user.
     *
     * @return array<string, bool>
     */
    private function getSelfEmailSet(): array
    {
        if (is_array($this->selfEmailSet)) {
            return $this->selfEmailSet;
        }

        $set = [];
        $candidates = [];
        $primaryEmail = (string) $this->rc->get_user_email();
        if ($primaryEmail !== '') {
            $candidates[] = $primaryEmail;
        }
        $userName = method_exists($this->rc, 'get_user_name') ? (string) $this->rc->get_user_name() : '';
        if ($userName !== '' && str_contains($userName, '@')) {
            $candidates[] = $userName;
        }
        if ($this->rc->user && method_exists($this->rc->user, 'list_identities')) {
            foreach ((array) $this->rc->user->list_identities() as $ident) {
                if (!empty($ident['email'])) {
                    $candidates[] = (string) $ident['email'];
                }
            }
        }

        foreach ($candidates as $addr) {
            $raw = strtolower(trim($addr));
            if ($raw === '') {
                continue;
            }
            $set[$raw] = true;
            $utf8 = strtolower(trim((string) rcube_utils::idn_to_utf8($raw)));
            $ascii = strtolower(trim((string) rcube_utils::idn_to_ascii($raw)));
            if ($utf8 !== '') {
                $set[$utf8] = true;
            }
            if ($ascii !== '') {
                $set[$ascii] = true;
            }
        }

        $this->selfEmailSet = $set;
        return $this->selfEmailSet;
    }

    private function label(string $key): string
    {
        return (string) call_user_func($this->labelFn, $key);
    }
}

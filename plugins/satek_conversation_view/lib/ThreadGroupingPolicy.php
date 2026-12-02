<?php

/**
 * Pure, stateless conversation grouping and fallback filtering policy.
 *
 * Designed with zero Roundcube/IMAP runtime dependencies so deterministic CLI
 * unit tests verify all anti-false-merge edge cases offline in milliseconds.
 */
class SatekThreadGroupingPolicy
{
    public const SUBJECT_FALLBACK_DAYS = 14;
    public const MIN_FALLBACK_SUBJECT_LEN = 6;

    /**
     * Extra RFC/automated-mail headers fetched alongside standard list headers.
     */
    public const EXTRA_FETCH_HEADERS = [
        'Auto-Submitted',
        'Precedence',
        'List-Id',
        'List-Unsubscribe',
        'X-Autoreply',
        'X-Auto-Response-Suppress',
        'X-Entity-Ref-ID',
    ];

    /**
     * Normalized automated / no-reply / transactional sender local-parts.
     */
    private const AUTOMATED_LOCAL_PART_PATTERN =
        '/^(?:no[-_.]?reply|do[-_.]?not[-_.]?reply|notifications?|notify|alerts?|' .
        'mailer[-_.]?daemon|postmaster|bounces?|newsletter|digest|receipts?|' .
        'billing|invoices?|updates?|automated|system|robot|daemon)(?:[+._-]|$)|' .
        '^(?:security|auto|bot|ci|builds?)$/i';

    /**
     * Subject keywords strongly indicative of system notifications / OTP / deploys / alerts.
     */
    private const TRANSACTIONAL_SUBJECT_PATTERN =
        '/(?:\b(?:otp|one[- ]time\s*(?:password|passcode|code)|verification\s*code|passcode|2fa|two[- ]factor|' .
        'security\s*alert|new\s+sign[- ]?in|suspicious\s+(?:login|sign[- ]?in|activity)|login\s*alert|' .
        'password\s*(?:reset|changed|updated)|failed\s+(?:preview\s+|production\s+)?deployment|' .
        '(?:preview|production)\s+deployment|build\s+(?:failed|error|succeeded)|deployment\s+(?:failed|ready|succeeded)|' .
        'pipeline\s+(?:failed|passed|succeeded)|payment\s+receipt|order\s*(?:confirmation|#\s*\d+)|' .
        'invoice\s*(?:#|\d+)|data\s+shared|' .
        'mã\s*xác\s*(?:minh|thực)|mật\s*khẩu\s*một\s*lần|cảnh\s*báo\s*bảo\s*mật|đăng\s*nhập\s*mới|' .
        'đặt\s*lại\s*mật\s*khẩu|hóa\s*đơn|biên\s*lai)\b|' .
        '^\[(?:vercel|github|gitlab|bitbucket|sentry|datadog|cloudflare|aws|netlify|linear|jira)\])/iu';

    /**
     * Decode/clean subject whitespace and detect Re/Fwd reply prefixes.
     *
     * @return array{clean: string, has_reply_prefix: bool}
     */
    public static function stripReplyPrefixes(string $subject): array
    {
        $clean = trim(preg_replace('/\s+/u', ' ', $subject) ?? '');
        $hasPrefix = false;

        while (preg_match('/^(?:re|fwd?|aw|tr|trl|sv|vs)\s*(?:\[\d+\])?:\s*(.*)$/iu', $clean, $m)) {
            $hasPrefix = true;
            $clean = trim($m[1]);
        }

        return [
            'clean' => $clean,
            'has_reply_prefix' => $hasPrefix,
        ];
    }

    public static function normalizeSubject(string $subject): string
    {
        $parsed = self::stripReplyPrefixes($subject);
        return mb_strtolower($parsed['clean'], 'UTF-8');
    }

    public static function hasThreadHeaders(array $msg): bool
    {
        return !empty($msg['in_reply_to']) || !empty($msg['references']);
    }

    /**
     * Collect normalized Message-ID targets referenced by or identifying a message.
     *
     * @return array<string, bool>
     */
    public static function extractMessageIdSet(array $msg): array
    {
        $set = [];
        $mid = self::normalizeMsgId((string) ($msg['message_id'] ?? ''));
        if ($mid !== '') {
            $set[$mid] = true;
        }
        foreach ((array) ($msg['in_reply_to'] ?? []) as $ref) {
            $norm = self::normalizeMsgId((string) $ref);
            if ($norm !== '') {
                $set[$norm] = true;
            }
        }
        foreach ((array) ($msg['references'] ?? []) as $ref) {
            $norm = self::normalizeMsgId((string) $ref);
            if ($norm !== '') {
                $set[$norm] = true;
            }
        }
        return $set;
    }

    public static function normalizeMsgId(string $raw): string
    {
        $raw = trim($raw);
        if ($raw === '' || str_starts_with($raw, 'mid:')) {
            return '';
        }
        if (preg_match('/<([^<>\s]+@[^<>\s]+)>/', $raw, $m)) {
            return strtolower(trim($m[1]));
        }
        $clean = strtolower(trim($raw, " \t\r\n<>"));
        return str_contains($clean, '@') ? $clean : '';
    }

    /**
     * True when two distinct messages share explicit RFC 5322 thread linkage
     * (either one replies/references the other, or both share an ancestor reference).
     */
    public static function hasRfcLink(array $a, array $b): bool
    {
        $setA = self::extractMessageIdSet($a);
        $setB = self::extractMessageIdSet($b);
        if (empty($setA) || empty($setB)) {
            return false;
        }
        return !empty(array_intersect_key($setA, $setB));
    }

    /**
     * Normalize header map lookup (case-insensitive, array-safe).
     */
    public static function getHeaderValue(array $others, string $headerName): string
    {
        $target = strtolower($headerName);
        foreach ($others as $k => $v) {
            if (strtolower((string) $k) !== $target) {
                continue;
            }
            if (is_array($v)) {
                return trim(implode(' ', array_map('strval', $v)));
            }
            return trim((string) $v);
        }
        return '';
    }

    /**
     * Classify automated, bulk, newsletter, no-reply, or transactional notifications
     * that must NEVER be grouped via headerless Subject fallback.
     *
     * @return array{is_system: bool, reason: string}
     */
    public static function classifySystemMail(array $msg): array
    {
        $others = (array) ($msg['others'] ?? []);

        $autoSubmitted = strtolower(self::getHeaderValue($others, 'auto-submitted'));
        if ($autoSubmitted !== '' && $autoSubmitted !== 'no') {
            return ['is_system' => true, 'reason' => 'header_auto_submitted'];
        }

        $precedence = strtolower(self::getHeaderValue($others, 'precedence'));
        if ($precedence !== '' && preg_match('/\b(bulk|list|junk)\b/i', $precedence)) {
            return ['is_system' => true, 'reason' => 'header_precedence'];
        }

        if (self::getHeaderValue($others, 'list-id') !== '') {
            return ['is_system' => true, 'reason' => 'header_list_id'];
        }

        if (self::getHeaderValue($others, 'list-unsubscribe') !== '') {
            return ['is_system' => true, 'reason' => 'header_list_unsubscribe'];
        }

        if (self::getHeaderValue($others, 'x-autoreply') !== '') {
            return ['is_system' => true, 'reason' => 'header_autoreply'];
        }

        $autoSuppress = strtolower(self::getHeaderValue($others, 'x-auto-response-suppress'));
        if ($autoSuppress !== '' && $autoSuppress !== 'none' && $autoSuppress !== '0') {
            return ['is_system' => true, 'reason' => 'header_auto_response_suppress'];
        }

        foreach ((array) ($msg['from_emails'] ?? []) as $addr) {
            $addr = strtolower(trim((string) $addr));
            $at = strpos($addr, '@');
            if ($at === false || $at === 0) {
                continue;
            }
            $local = substr($addr, 0, $at);
            if (preg_match(self::AUTOMATED_LOCAL_PART_PATTERN, $local)) {
                return ['is_system' => true, 'reason' => 'sender_automated'];
            }
        }

        $subj = (string) ($msg['subject'] ?? '');
        $parsedSubj = self::stripReplyPrefixes($subj);
        if (!$parsedSubj['has_reply_prefix'] && $parsedSubj['clean'] !== '') {
            if (preg_match(self::TRANSACTIONAL_SUBJECT_PATTERN, $parsedSubj['clean'])) {
                return ['is_system' => true, 'reason' => 'subject_transactional'];
            }
        }

        return ['is_system' => false, 'reason' => 'human_candidate'];
    }

    /**
     * Extract non-self participant emails so owner address alone never bridges unrelated recipients.
     *
     * @param array<string, bool> $selfEmails Lowercase map of owner identities
     * @return string[]
     */
    public static function extractExternalParticipants(array $msg, array $selfEmails): array
    {
        $ext = [];
        $buckets = [
            (array) ($msg['from_emails'] ?? []),
            (array) ($msg['to_emails'] ?? []),
            (array) ($msg['cc_emails'] ?? []),
        ];
        foreach ($buckets as $group) {
            foreach ($group as $email) {
                $addr = strtolower(trim((string) $email));
                if ($addr === '' || isset($selfEmails[$addr])) {
                    continue;
                }
                $ext[$addr] = $addr;
            }
        }
        return array_values($ext);
    }

    /**
     * Determine whether a single message is even eligible to initiate/join a
     * headerless Subject-fallback search.
     *
     * @return array{eligible: bool, reason: string}
     */
    public static function isSubjectFallbackEligible(array $msg, array $selfEmails): array
    {
        $norm = self::normalizeSubject((string) ($msg['subject'] ?? ''));
        if (mb_strlen($norm, 'UTF-8') < self::MIN_FALLBACK_SUBJECT_LEN) {
            return ['eligible' => false, 'reason' => 'subject_too_short'];
        }

        $sys = self::classifySystemMail($msg);
        if ($sys['is_system']) {
            return ['eligible' => false, 'reason' => $sys['reason']];
        }

        $ext = self::extractExternalParticipants($msg, $selfEmails);
        if (empty($ext)) {
            return ['eligible' => false, 'reason' => 'no_external_participants'];
        }

        return ['eligible' => true, 'reason' => 'eligible'];
    }

    /**
     * Master Decision Table evaluator for linking message $a and message $b.
     *
     * Layer 1: Explicit RFC References / In-Reply-To / shared ancestor IDs -> ALWAYS MERGE.
     * Layer 2: Strict Subject-fallback policy -> ONLY merge genuine human correspondence
     *          sharing >= 1 non-self participant, identical normalized subject, matching
     *          optional X-Entity-Ref-ID, <= windowDays apart, and reply-shaped syntax.
     *
     * @param array<string, bool> $selfEmails
     * @return array{merge: bool, reason: string}
     */
    public static function evaluatePair(
        array $a,
        array $b,
        array $selfEmails,
        int $windowDays = self::SUBJECT_FALLBACK_DAYS
    ): array {
        if (self::hasRfcLink($a, $b)) {
            return ['merge' => true, 'reason' => 'rfc_thread_link'];
        }

        return self::canLinkBySubjectFallback($a, $b, $selfEmails, $windowDays);
    }

    /**
     * Strict headerless Subject-fallback predicate (separated cleanly from RFC links).
     *
     * @param array<string, bool> $selfEmails
     * @return array{merge: bool, reason: string}
     */
    public static function canLinkBySubjectFallback(
        array $a,
        array $b,
        array $selfEmails,
        int $windowDays = self::SUBJECT_FALLBACK_DAYS
    ): array {
        // If either email declares explicit RFC reply references that don't intersect
        // the pair (evaluatePair already checked hasRfcLink), never force-merge by Subject.
        if (self::hasThreadHeaders($a) || self::hasThreadHeaders($b)) {
            return ['merge' => false, 'reason' => 'mismatched_rfc_references'];
        }

        $parsedA = self::stripReplyPrefixes((string) ($a['subject'] ?? ''));
        $parsedB = self::stripReplyPrefixes((string) ($b['subject'] ?? ''));
        $normA = mb_strtolower($parsedA['clean'], 'UTF-8');
        $normB = mb_strtolower($parsedB['clean'], 'UTF-8');

        if ($normA === '' || $normA !== $normB || mb_strlen($normA, 'UTF-8') < self::MIN_FALLBACK_SUBJECT_LEN) {
            return ['merge' => false, 'reason' => 'subject_mismatch_or_short'];
        }

        $tsA = (int) ($a['timestamp'] ?? 0);
        $tsB = (int) ($b['timestamp'] ?? 0);
        if ($tsA <= 0 || $tsB <= 0 || abs($tsA - $tsB) > ($windowDays * 86400)) {
            return ['merge' => false, 'reason' => 'outside_time_window'];
        }

        // Strict X-Entity-Ref-ID equality: prevents merging same-day Google alerts/shares
        $refA = self::getHeaderValue((array) ($a['others'] ?? []), 'x-entity-ref-id');
        $refB = self::getHeaderValue((array) ($b['others'] ?? []), 'x-entity-ref-id');
        if ($refA !== '' || $refB !== '') {
            if ($refA === '' || $refB === '' || $refA !== $refB) {
                return ['merge' => false, 'reason' => 'entity_ref_mismatch'];
            }
        }

        $sysA = self::classifySystemMail($a);
        if ($sysA['is_system']) {
            return ['merge' => false, 'reason' => $sysA['reason']];
        }
        $sysB = self::classifySystemMail($b);
        if ($sysB['is_system']) {
            return ['merge' => false, 'reason' => $sysB['reason']];
        }

        // At least one side must have an explicit Re:/Fwd: prefix so two repeated fresh
        // broadcasts/status updates with identical subjects never merge accidentally.
        if (!$parsedA['has_reply_prefix'] && !$parsedB['has_reply_prefix']) {
            return ['merge' => false, 'reason' => 'no_reply_prefix_on_pair'];
        }

        // Must share >= 1 external (non-self) email address — blocks Sent:1 <-> Sent:2 bug
        $extA = self::extractExternalParticipants($a, $selfEmails);
        $extB = self::extractExternalParticipants($b, $selfEmails);
        if (empty($extA) || empty($extB) || empty(array_intersect($extA, $extB))) {
            return ['merge' => false, 'reason' => 'no_shared_external_participant'];
        }

        return ['merge' => true, 'reason' => 'subject_fallback_verified'];
    }
}

<?php

/**
 * Deterministic CLI Unit Tests for SatekThreadGroupingPolicy.
 * Run with: php plugins/satek_conversation_view/tests/thread_grouping_policy_test.php
 */

require_once dirname(__DIR__) . '/lib/ThreadGroupingPolicy.php';

$selfEmails = [
    'god@vitrasau.info.vn' => true,
    'manhhieu@vitrasau.info.vn' => true,
];

$passed = 0;
$failed = 0;

function assertDecision(string $name, array $a, array $b, array $selfEmails, bool $expectedMerge, ?string $expectedReasonContains = null): void
{
    global $passed, $failed;
    $res = SatekThreadGroupingPolicy::evaluatePair($a, $b, $selfEmails);
    $ok = ($res['merge'] === $expectedMerge);
    if ($ok && $expectedReasonContains !== null) {
        $ok = str_contains($res['reason'], $expectedReasonContains);
    }
    if ($ok) {
        $passed++;
        echo "[PASS] {$name} => merge=" . ($res['merge'] ? 'true' : 'false') . " ({$res['reason']})\n";
    } else {
        $failed++;
        $expStr = $expectedMerge ? 'true' : 'false';
        $gotStr = $res['merge'] ? 'true' : 'false';
        fwrite(STDERR, "[FAIL] {$name}: expected merge={$expStr}" . ($expectedReasonContains ? " (~{$expectedReasonContains})" : '') . ", got merge={$gotStr} ({$res['reason']})\n");
    }
}

$t0 = strtotime('2026-12-01 09:00:00 UTC');

// 1. Prod regression: Sent:1 (to tranmanhhieu10) vs Sent:2 (to hieubkbk10), both "Chào Hiếu", shared self owner
assertDecision(
    'Prod Sent:1 vs Sent:2 different external recipients with shared self owner -> SEPARATE',
    [
        'subject' => 'Chào Hiếu',
        'from_emails' => ['god@vitrasau.info.vn'],
        'to_emails' => ['tranmanhhieu10@gmail.com'],
        'cc_emails' => [],
        'message_id' => 'sent1@vitrasau.info.vn',
        'in_reply_to' => [],
        'references' => [],
        'timestamp' => strtotime('2026-11-23 17:05:00 UTC'),
        'others' => [],
    ],
    [
        'subject' => 'Chào Hiếu',
        'from_emails' => ['god@vitrasau.info.vn'],
        'to_emails' => ['hieubkbk10@gmail.com'],
        'cc_emails' => [],
        'message_id' => 'sent2@vitrasau.info.vn',
        'in_reply_to' => [],
        'references' => [],
        'timestamp' => strtotime('2026-11-26 16:12:00 UTC'),
        'others' => [],
    ],
    $selfEmails,
    false
);

// 2. Vercel deployment alerts across days (noreply + transactional subject)
assertDecision(
    'Vercel deployment notifications across different days -> SEPARATE',
    [
        'subject' => 'Failed preview deployment on team satek-web',
        'from_emails' => ['notifications@vercel.com'],
        'to_emails' => ['god@vitrasau.info.vn'],
        'cc_emails' => [],
        'message_id' => 'vercel1@vercel.com',
        'in_reply_to' => [],
        'references' => [],
        'timestamp' => $t0,
        'others' => ['auto-submitted' => 'auto-generated'],
    ],
    [
        'subject' => 'Failed preview deployment on team satek-web',
        'from_emails' => ['notifications@vercel.com'],
        'to_emails' => ['god@vitrasau.info.vn'],
        'cc_emails' => [],
        'message_id' => 'vercel2@vercel.com',
        'in_reply_to' => [],
        'references' => [],
        'timestamp' => $t0 + 86400,
        'others' => ['auto-submitted' => 'auto-generated'],
    ],
    $selfEmails,
    false
);

// 3. Same-day Google security / data-share alerts with distinct X-Entity-Ref-ID
assertDecision(
    'Google security alerts same day with distinct X-Entity-Ref-ID -> SEPARATE',
    [
        'subject' => 'Security alert',
        'from_emails' => ['no-reply@accounts.google.com'],
        'to_emails' => ['god@vitrasau.info.vn'],
        'cc_emails' => [],
        'message_id' => 'g1@accounts.google.com',
        'in_reply_to' => [],
        'references' => [],
        'timestamp' => $t0,
        'others' => ['x-entity-ref-id' => 'sec-event-aaa-111'],
    ],
    [
        'subject' => 'Security alert',
        'from_emails' => ['no-reply@accounts.google.com'],
        'to_emails' => ['god@vitrasau.info.vn'],
        'cc_emails' => [],
        'message_id' => 'g2@accounts.google.com',
        'in_reply_to' => [],
        'references' => [],
        'timestamp' => $t0 + 1800,
        'others' => ['x-entity-ref-id' => 'sec-event-bbb-222'],
    ],
    $selfEmails,
    false,
    'entity_ref_mismatch'
);

// 3b. Distinct X-Entity-Ref-ID even from a non-noreply human-looking address without RFC refs
assertDecision(
    'Distinct X-Entity-Ref-ID even on Re: without References -> SEPARATE',
    [
        'subject' => 'Document access notification',
        'from_emails' => ['drive-shares@google.com'],
        'to_emails' => ['god@vitrasau.info.vn'],
        'cc_emails' => [],
        'message_id' => 'doc1@google.com',
        'in_reply_to' => [],
        'references' => [],
        'timestamp' => $t0,
        'others' => ['x-entity-ref-id' => 'file-1'],
    ],
    [
        'subject' => 'Re: Document access notification',
        'from_emails' => ['drive-shares@google.com'],
        'to_emails' => ['god@vitrasau.info.vn'],
        'cc_emails' => [],
        'message_id' => 'doc2@google.com',
        'in_reply_to' => [],
        'references' => [],
        'timestamp' => $t0 + 600,
        'others' => ['x-entity-ref-id' => 'file-2'],
    ],
    $selfEmails,
    false,
    'entity_ref_mismatch'
);

// 4. OTP verification emails 3 minutes apart from custom support sender
assertDecision(
    'OTP verification code emails minutes apart -> SEPARATE',
    [
        'subject' => 'Your verification code for Satek Portal',
        'from_emails' => ['auth@partner.io'],
        'to_emails' => ['god@vitrasau.info.vn'],
        'cc_emails' => [],
        'message_id' => 'otp1@partner.io',
        'in_reply_to' => [],
        'references' => [],
        'timestamp' => $t0,
        'others' => [],
    ],
    [
        'subject' => 'Your verification code for Satek Portal',
        'from_emails' => ['auth@partner.io'],
        'to_emails' => ['god@vitrasau.info.vn'],
        'cc_emails' => [],
        'message_id' => 'otp2@partner.io',
        'in_reply_to' => [],
        'references' => [],
        'timestamp' => $t0 + 180,
        'others' => [],
    ],
    $selfEmails,
    false,
    'subject_transactional'
);

// 5. Newsletter with List-Unsubscribe + Precedence: bulk (even if sender looks normal)
assertDecision(
    'Newsletter with List-Unsubscribe & Precedence bulk -> SEPARATE',
    [
        'subject' => 'Weekly Engineering Insights',
        'from_emails' => ['editor@techdigest.example'],
        'to_emails' => ['god@vitrasau.info.vn'],
        'cc_emails' => [],
        'message_id' => 'n1@techdigest.example',
        'in_reply_to' => [],
        'references' => [],
        'timestamp' => $t0,
        'others' => [
            'precedence' => 'bulk',
            'list-unsubscribe' => '<mailto:unsub@techdigest.example>',
        ],
    ],
    [
        'subject' => 'Re: Weekly Engineering Insights',
        'from_emails' => ['editor@techdigest.example'],
        'to_emails' => ['god@vitrasau.info.vn'],
        'cc_emails' => [],
        'message_id' => 'n2@techdigest.example',
        'in_reply_to' => [],
        'references' => [],
        'timestamp' => $t0 + 604800,
        'others' => [
            'precedence' => 'bulk',
            'list-unsubscribe' => '<mailto:unsub@techdigest.example>',
        ],
    ],
    $selfEmails,
    false,
    'header_'
);

// 6. Two unrelated fresh status messages without Re:/Fwd: to the SAME recipient
assertDecision(
    'Repeated fresh same-subject mail without Re: prefix -> SEPARATE',
    [
        'subject' => 'Báo cáo công việc tuần',
        'from_emails' => ['god@vitrasau.info.vn'],
        'to_emails' => ['hieubkbk10@gmail.com'],
        'cc_emails' => [],
        'message_id' => 'r1@vitrasau.info.vn',
        'in_reply_to' => [],
        'references' => [],
        'timestamp' => $t0,
        'others' => [],
    ],
    [
        'subject' => 'Báo cáo công việc tuần',
        'from_emails' => ['god@vitrasau.info.vn'],
        'to_emails' => ['hieubkbk10@gmail.com'],
        'cc_emails' => [],
        'message_id' => 'r2@vitrasau.info.vn',
        'in_reply_to' => [],
        'references' => [],
        'timestamp' => $t0 + 7 * 86400,
        'others' => [],
    ],
    $selfEmails,
    false,
    'no_reply_prefix_on_pair'
);

// 7. Genuine human thread missing References (stripped client) with shared external participant -> MERGE
assertDecision(
    'Human conversation Chào Hiếu -> Re: Chào Hiếu missing References within 14d -> MERGE',
    [
        'subject' => 'Chào Hiếu',
        'from_emails' => ['god@vitrasau.info.vn'],
        'to_emails' => ['hieubkbk10@gmail.com'],
        'cc_emails' => [],
        'message_id' => 'm1@vitrasau.info.vn',
        'in_reply_to' => [],
        'references' => [],
        'timestamp' => $t0,
        'others' => [],
    ],
    [
        'subject' => 'Re: Chào Hiếu',
        'from_emails' => ['hieubkbk10@gmail.com'],
        'to_emails' => ['god@vitrasau.info.vn'],
        'cc_emails' => [],
        'message_id' => 'm2@gmail.com',
        'in_reply_to' => [],
        'references' => [],
        'timestamp' => $t0 + 3600,
        'others' => [],
    ],
    $selfEmails,
    true,
    'subject_fallback_verified'
);

// 8. Genuine human fallback beyond 14-day window -> SEPARATE
assertDecision(
    'Headerless Re: beyond 14 days -> SEPARATE',
    [
        'subject' => 'Chào Hiếu',
        'from_emails' => ['god@vitrasau.info.vn'],
        'to_emails' => ['hieubkbk10@gmail.com'],
        'cc_emails' => [],
        'message_id' => 'old1@vitrasau.info.vn',
        'in_reply_to' => [],
        'references' => [],
        'timestamp' => $t0,
        'others' => [],
    ],
    [
        'subject' => 'Re: Chào Hiếu',
        'from_emails' => ['hieubkbk10@gmail.com'],
        'to_emails' => ['god@vitrasau.info.vn'],
        'cc_emails' => [],
        'message_id' => 'old2@gmail.com',
        'in_reply_to' => [],
        'references' => [],
        'timestamp' => $t0 + (20 * 86400),
        'others' => [],
    ],
    $selfEmails,
    false,
    'outside_time_window'
);

// 9. Explicit RFC References / In-Reply-To ALWAYS merges across days & subject edits (even automated ticket reply!)
assertDecision(
    'RFC References links across 45 days & edited subject -> MERGE',
    [
        'subject' => 'Chào bạn hiền',
        'from_emails' => ['hieubkbk10@gmail.com'],
        'to_emails' => ['god@vitrasau.info.vn'],
        'cc_emails' => [],
        'message_id' => 'root-abc@gmail.com',
        'in_reply_to' => [],
        'references' => [],
        'timestamp' => $t0,
        'others' => [],
    ],
    [
        'subject' => '[AutoTest] Inline Reply Verify',
        'from_emails' => ['god@vitrasau.info.vn'],
        'to_emails' => ['hieubkbk10@gmail.com'],
        'cc_emails' => [],
        'message_id' => 'reply-xyz@vitrasau.info.vn',
        'in_reply_to' => ['root-abc@gmail.com'],
        'references' => ['root-abc@gmail.com'],
        'timestamp' => $t0 + (45 * 86400),
        'others' => [],
    ],
    $selfEmails,
    true,
    'rfc_thread_link'
);

// 10. Sibling replies sharing References root (even if root missing) -> MERGE
assertDecision(
    'Sibling replies sharing ancestor References -> MERGE',
    [
        'subject' => 'Re: Dự án Q1',
        'from_emails' => ['a@partner.com'],
        'to_emails' => ['god@vitrasau.info.vn'],
        'cc_emails' => [],
        'message_id' => 'c1@partner.com',
        'in_reply_to' => ['missing-root@vitrasau.info.vn'],
        'references' => ['missing-root@vitrasau.info.vn'],
        'timestamp' => $t0 + 100,
        'others' => [],
    ],
    [
        'subject' => 'Re: Dự án Q1',
        'from_emails' => ['god@vitrasau.info.vn'],
        'to_emails' => ['a@partner.com'],
        'cc_emails' => [],
        'message_id' => 'c2@vitrasau.info.vn',
        'in_reply_to' => ['missing-root@vitrasau.info.vn'],
        'references' => ['missing-root@vitrasau.info.vn'],
        'timestamp' => $t0 + 200,
        'others' => [],
    ],
    $selfEmails,
    true,
    'rfc_thread_link'
);

// 11. Message with conflicting References pointing elsewhere must NEVER merge via Subject fallback
assertDecision(
    'Unrelated References to another thread cannot fallback-merge -> SEPARATE',
    [
        'subject' => 'Chào Hiếu',
        'from_emails' => ['god@vitrasau.info.vn'],
        'to_emails' => ['hieubkbk10@gmail.com'],
        'cc_emails' => [],
        'message_id' => 's1@vitrasau.info.vn',
        'in_reply_to' => [],
        'references' => [],
        'timestamp' => $t0,
        'others' => [],
    ],
    [
        'subject' => 'Re: Chào Hiếu',
        'from_emails' => ['hieubkbk10@gmail.com'],
        'to_emails' => ['god@vitrasau.info.vn'],
        'cc_emails' => [],
        'message_id' => 's2@gmail.com',
        'in_reply_to' => ['different-thread@gmail.com'],
        'references' => ['different-thread@gmail.com'],
        'timestamp' => $t0 + 500,
        'others' => [],
    ],
    $selfEmails,
    false,
    'mismatched_rfc_references'
);

// 12. Even WITH Re: prefix, Sent mail to two different external recipients with only self overlap -> no_shared_external_participant
assertDecision(
    'Re: Chào Hiếu to two different external recipients with only self overlap -> SEPARATE',
    [
        'subject' => 'Chào Hiếu',
        'from_emails' => ['god@vitrasau.info.vn'],
        'to_emails' => ['tranmanhhieu10@gmail.com'],
        'cc_emails' => [],
        'message_id' => 'rx1@vitrasau.info.vn',
        'in_reply_to' => [],
        'references' => [],
        'timestamp' => $t0,
        'others' => [],
    ],
    [
        'subject' => 'Re: Chào Hiếu',
        'from_emails' => ['god@vitrasau.info.vn'],
        'to_emails' => ['hieubkbk10@gmail.com'],
        'cc_emails' => [],
        'message_id' => 'rx2@vitrasau.info.vn',
        'in_reply_to' => [],
        'references' => [],
        'timestamp' => $t0 + 3600,
        'others' => [],
    ],
    $selfEmails,
    false,
    'no_shared_external_participant'
);

// 13. Bracketed [Vercel] alert even without automated headers or Re: -> subject_transactional via eligibility
$vercelPrefixed = [
    'subject' => '[Vercel] Build status',
    'from_emails' => ['deploy@custom.example'],
    'to_emails' => ['god@vitrasau.info.vn'],
    'cc_emails' => [],
    'message_id' => 'v1@custom.example',
    'in_reply_to' => [],
    'references' => [],
    'timestamp' => $t0,
    'others' => [],
];
$elig = SatekThreadGroupingPolicy::isSubjectFallbackEligible($vercelPrefixed, $selfEmails);
if ($elig['eligible'] === false && $elig['reason'] === 'subject_transactional') {
    $passed++;
    echo "[PASS] Bracketed [Vercel] alert blocked cleanly by isSubjectFallbackEligible ({$elig['reason']})\n";
} else {
    $failed++;
    fwrite(STDERR, "[FAIL] Expected [Vercel] ineligible (subject_transactional)\n");
}

echo "\nSummary: {$passed} passed, {$failed} failed.\n";
exit($failed > 0 ? 1 : 0);

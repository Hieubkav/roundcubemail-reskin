<?php

/**
 * Deterministic CLI Unit Tests for SatekThreadingLock invariants.
 * Run with: php plugins/satek_conversation_view/tests/threading_lock_test.php
 */

require_once dirname(__DIR__) . '/lib/ThreadingLock.php';

$passed = 0;
$failed = 0;

function assertSameValue(string $label, $expected, $actual): void
{
    global $passed, $failed;
    if ($expected === $actual) {
        $passed++;
        echo "[PASS] {$label}\n";
    } else {
        $failed++;
        fwrite(STDERR, "[FAIL] {$label}\nExpected: " . var_export($expected, true) . "\nActual:   " . var_export($actual, true) . "\n");
    }
}

assertSameValue(
    'default_list_mode always resolves to threads even if list passed',
    'threads',
    SatekThreadingLock::filterConfigGet('default_list_mode', 'list')
);

assertSameValue(
    'legacy false entries in message_threading map are coerced to true',
    ['INBOX' => true, 'Sent' => true, 'Custom' => true],
    SatekThreadingLock::filterConfigGet('message_threading', ['INBOX' => false, 'Sent' => 0, 'Custom' => true, '' => false])
);

assertSameValue(
    'wildcard config_get locks threading without touching sort preferences',
    ['default_list_mode' => 'threads', 'message_threading' => ['INBOX' => true], 'message_sort_col' => 'arrival', 'message_sort_order' => 'DESC'],
    SatekThreadingLock::filterConfigGet('*', ['default_list_mode' => 'list', 'message_threading' => ['INBOX' => false], 'message_sort_col' => 'arrival', 'message_sort_order' => 'DESC'])
);

assertSameValue(
    'non-threading config key stays unchanged',
    'date',
    SatekThreadingLock::filterConfigGet('message_sort_col', 'date')
);

assertSameValue(
    'preferences_update coerces message_threading false to true while preserving sort col',
    ['message_threading' => ['INBOX' => true, 'Archive' => true], 'message_sort_col' => 'subject'],
    SatekThreadingLock::sanitizePrefsForSave(['message_threading' => ['INBOX' => false, 'Archive' => 0], 'message_sort_col' => 'subject'])
);

// Test _threads=0 coercion without fabricating unset inputs
$get = ['_threads' => '0', '_sort' => 'date_DESC'];
$post = [];
$req = ['_threads' => '0'];
SatekThreadingLock::enforceRequestInputs($get, $post, $req, false);
assertSameValue('GET _threads=0 forced to 1 without altering _sort', ['_threads' => '1', '_sort' => 'date_DESC'], $get);
assertSameValue('POST stays empty when _threads not sent', [], $post);
assertSameValue('REQUEST _threads=0 forced to 1', ['_threads' => '1'], $req);

// Test settings folder _viewmode=0 coercion
$sGet = [];
$sPost = ['_viewmode' => '0', '_name' => 'Work'];
$sReq = ['_viewmode' => '0'];
SatekThreadingLock::enforceRequestInputs($sGet, $sPost, $sReq, true);
assertSameValue('POST _viewmode=0 coerced to 1 in settings', ['_viewmode' => '1', '_name' => 'Work'], $sPost);
assertSameValue('REQUEST _viewmode=0 coerced to 1 in settings', ['_viewmode' => '1'], $sReq);

echo "\nSummary: {$passed} passed, {$failed} failed.\n";
exit($failed > 0 ? 1 : 0);

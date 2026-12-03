<?php

// Satek Mailcow (CRM mailboxes). Overrides local cPanel IMAP/SMTP.
$config['imap_host'] = 'ssl://mailpro.satek.vn:993';
$config['smtp_host'] = 'tls://mailpro.satek.vn:587';
$config['smtp_user'] = '%u';
$config['smtp_pass'] = '%p';

// Default UI language to Vietnamese on first visit (ignores browser Accept-Language).
// Respect last-chosen language cookie (rc_lang) after user sets language in Settings.
$config['language'] = 'vi_VN';
if (
    !empty($_COOKIE['rc_lang'])
    && is_string($_COOKIE['rc_lang'])
    && preg_match('/^[a-zA-Z0-9_-]{2,15}$/', $_COOKIE['rc_lang'])
    && is_dir(__DIR__ . '/../program/localization/' . $_COOKIE['rc_lang'])
) {
    $config['language'] = $_COOKIE['rc_lang'];
}

// Enable unified quick signature popover & Gmail-style cross-folder conversation view.
if (!isset($config['plugins']) || !is_array($config['plugins'])) {
    $config['plugins'] = [];
}
if (!in_array('satek_signature_quick', $config['plugins'], true)) {
    $config['plugins'][] = 'satek_signature_quick';
}
if (!in_array('satek_conversation_view', $config['plugins'], true)) {
    $config['plugins'][] = 'satek_conversation_view';
}

// Put Be Vietnam Pro first in TinyMCE font dropdown and make it default HTML font.
$satekDefaultFonts = (isset($config['available_fonts']) && is_array($config['available_fonts']))
    ? $config['available_fonts']
    : [
        'Andale Mono' => '"Andale Mono",Times,monospace',
        'Arial' => 'Arial,Helvetica,sans-serif',
        'Arial Black' => '"Arial Black","Avant Garde",sans-serif',
        'Book Antiqua' => '"Book Antiqua",Palatino,serif',
        'Courier New' => '"Courier New",Courier,monospace',
        'Georgia' => 'Georgia,Palatino,serif',
        'Helvetica' => 'Helvetica,Arial,sans-serif',
        'Impact' => 'Impact,Chicago,sans-serif',
        'Tahoma' => 'Tahoma,Arial,Helvetica,sans-serif',
        'Terminal' => 'Terminal,Monaco,monospace',
        'Times New Roman' => '"Times New Roman",Times,serif',
        'Trebuchet MS' => '"Trebuchet MS",Geneva,sans-serif',
        'Verdana' => 'Verdana,Geneva,sans-serif',
    ];
$config['available_fonts'] = [
    'Be Vietnam Pro' => '"Be Vietnam Pro",system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif',
] + $satekDefaultFonts;
$config['default_font'] = 'Be Vietnam Pro';

// Enforce Gmail-style threaded grouping globally across all folders & ignore stale "list" user prefs
$config['default_list_mode'] = 'threads';
if (!isset($config['dont_override']) || !is_array($config['dont_override'])) {
    $config['dont_override'] = [];
}
foreach (['default_list_mode', 'message_threading'] as $satekLockedPref) {
    if (!in_array($satekLockedPref, $config['dont_override'], true)) {
        $config['dont_override'][] = $satekLockedPref;
    }
}

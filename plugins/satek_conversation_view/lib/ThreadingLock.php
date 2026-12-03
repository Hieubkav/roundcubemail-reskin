<?php

/**
 * Pure invariants enforcing threaded grouping ("threads") across Roundcube config,
 * user preferences, folder forms, and request inputs.
 *
 * Keeps sort column/order customizable while blocking any transition to flat "list" mode.
 */
final class SatekThreadingLock
{
    /**
     * Normalize per-folder message_threading map so no folder retains false/0.
     *
     * @param mixed $value Raw message_threading map from config or user prefs
     *
     * @return array<string, bool>
     */
    public static function normalizeThreadingMap($value): array
    {
        if (!is_array($value)) {
            return [];
        }

        $out = [];
        foreach ($value as $folder => $enabled) {
            if (!is_string($folder) && !is_int($folder)) {
                continue;
            }
            $name = (string) $folder;
            if ($name === '') {
                continue;
            }
            $out[$name] = true;
        }

        return $out;
    }

    /**
     * Override config_get results for threading keys while leaving sorting/other options untouched.
     *
     * @param string $name   Config key or '*'
     * @param mixed  $result Current resolved value
     *
     * @return mixed
     */
    public static function filterConfigGet(string $name, $result)
    {
        if ($name === 'default_list_mode') {
            return 'threads';
        }

        if ($name === 'message_threading') {
            return self::normalizeThreadingMap($result);
        }

        if ($name === '*' && is_array($result)) {
            $result['default_list_mode'] = 'threads';
            if (array_key_exists('message_threading', $result)) {
                $result['message_threading'] = self::normalizeThreadingMap($result['message_threading']);
            }
        }

        return $result;
    }

    /**
     * Coerce outgoing preference saves so message_threading can never persist false.
     */
    public static function sanitizePrefsForSave(array $prefs): array
    {
        if (array_key_exists('default_list_mode', $prefs)) {
            $prefs['default_list_mode'] = 'threads';
        }
        if (array_key_exists('message_threading', $prefs)) {
            $prefs['message_threading'] = self::normalizeThreadingMap($prefs['message_threading']);
        }

        return $prefs;
    }

    /**
     * Coerce explicit mode toggle inputs (_threads / _viewmode) to threaded ('1') when present.
     */
    public static function enforceRequestInputs(array &$get, array &$post, array &$request, bool $isSettings = false): void
    {
        if (array_key_exists('_threads', $get)) {
            $get['_threads'] = '1';
        }
        if (array_key_exists('_threads', $post)) {
            $post['_threads'] = '1';
        }
        if (array_key_exists('_threads', $request)) {
            $request['_threads'] = '1';
        }

        if ($isSettings) {
            if (array_key_exists('_viewmode', $post)) {
                $post['_viewmode'] = '1';
            }
            if (array_key_exists('_viewmode', $request)) {
                $request['_viewmode'] = '1';
            }
        }
    }
}

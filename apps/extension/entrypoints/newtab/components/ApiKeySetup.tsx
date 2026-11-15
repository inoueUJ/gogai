import { useState } from 'react';

import { looksLikeApiKey } from '@/lib/api-key';

import { btn } from './ui';

export function ApiKeySetup({ onSave }: { onSave: (key: string) => void }) {
  const [value, setValue] = useState('');
  const valid = looksLikeApiKey(value);

  return (
    <div style={{ maxWidth: 520, margin: '12vh auto', padding: 24, fontFamily: 'system-ui' }}>
      <h1 style={{ fontSize: 24 }}>Anthropic の API キーを入れる</h1>
      <p style={{ lineHeight: 1.6 }}>
        この拡張機能は、Anthropic の API と直接やりとりする。キーはこの Mac の{' '}
        <code>chrome.storage.local</code> に保存され、ほかの場所には送られない。
      </p>
      <input
        type="password"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="sk-ant-..."
        style={{
          width: '100%',
          padding: 12,
          fontSize: 14,
          borderRadius: 4,
          border: '1px solid #ddd',
          fontFamily: 'ui-monospace, monospace',
          boxSizing: 'border-box',
        }}
      />
      <button
        style={{ ...btn, marginTop: 16, opacity: valid ? 1 : 0.5 }}
        disabled={!valid}
        onClick={() => onSave(value.trim())}
      >
        キーを保存
      </button>
    </div>
  );
}

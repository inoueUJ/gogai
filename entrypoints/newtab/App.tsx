import { useEffect, useState } from 'react';
import type { Browser } from 'wxt/browser';

type HistoryItem = Browser.history.HistoryItem;

function App() {
  const [items, setItems] = useState<HistoryItem[]>([]);

  const today = new Date().toLocaleDateString('ja-JP', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  });

  useEffect(() => {
    // text が空だと、全部の履歴が対象になる。
    // 開始時刻を書かないと、直近24時間の分だけが返る。
    browser.history.search({ text: '', maxResults: 50 }).then(setItems);
  }, []);

  return (
    <main>
      <h1>号外</h1>
      <p>{today}</p>
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            <a href={item.url}>{item.title || item.url}</a>（{item.visitCount}回）
          </li>
        ))}
      </ul>
    </main>
  );
}

export default App;

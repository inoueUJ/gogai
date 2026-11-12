function App() {
  const today = new Date().toLocaleDateString('ja-JP', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  });

  return (
    <main>
      <h1>号外</h1>
      <p>{today}</p>
    </main>
  );
}

export default App;

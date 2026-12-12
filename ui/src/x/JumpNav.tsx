/** Links to the sections of a long page. Each moves the focus to its section, so the keyboard lands there too. */
export function JumpNav({ label, items }: { label: string; items: { id: string; label: string; note?: string | number }[] }) {
  const go = (id: string) => {
    const section = document.getElementById(id);
    if (!section) return;
    section.scrollIntoView({ behavior: "smooth", block: "start" });
    section.focus({ preventScroll: true });
  };
  return (
    <nav className="jump-nav" aria-label={label}>
      {items.map((item) => (
        <a
          key={item.id}
          href={`#${item.id}`}
          onClick={(event) => {
            event.preventDefault();
            go(item.id);
          }}
        >
          {item.label}
          {item.note !== undefined && <span className="mono">{item.note}</span>}
        </a>
      ))}
    </nav>
  );
}

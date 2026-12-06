export function isOverdue(dueDate) {
  if (!dueDate) return false;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return new Date(dueDate) < today;
}

export function getTimeUntil(date) {
  if (!date) return '—';
  const now = new Date();
  const target = new Date(date);
  const diff = target - now;
  const hours = Math.floor(diff / (1000 * 60 * 60));
  const minutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));

  if (diff < 0) {
    const absHours = Math.abs(hours);
    if (absHours >= 24) return `${Math.floor(absHours / 24)}d overdue`;
    return `${absHours}h overdue`;
  }
  if (hours >= 24) return `in ${Math.floor(hours / 24)}d`;
  if (hours > 0) return `in ${hours}h`;
  if (minutes > 0) return `in ${minutes}m`;
  return 'now';
}

export function formatDueDate(date) {
  if (!date) return '—';
  const d = new Date(date);
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} · ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
}

export function toDatetimeLocalValue(date) {
  if (!date) return '';
  const d = new Date(date);
  return (
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T` +
    `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  );
}

/**
 * Notes for a task row: the task's own notes plus the linked lead's notes (newest first).
 * `latest` is one line for the cell, `full` is every note for the hover tooltip.
 */
export function taskNotesPreview(task) {
  const oneLine = (t) => String(t || '').replace(/\s+/g, ' ').trim();
  const items = [];
  if (oneLine(task?.notes)) items.push({ label: 'Task', text: String(task.notes).trim(), at: task.updatedAt || task.createdAt });
  const leadNotes = (Array.isArray(task?.leadId?.notes) ? task.leadId.notes : [])
    .filter((n) => n && typeof n.text === 'string' && n.text.trim())
    .slice()
    .sort((a, b) => new Date(b.addedAt || 0) - new Date(a.addedAt || 0));
  leadNotes.forEach((n) => items.push({ label: 'Lead', text: n.text.trim(), at: n.addedAt }));
  if (!items.length) return { latest: '', full: '', count: 0 };
  const full = items
    .map((n) => {
      const when = n.at ? new Date(n.at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '';
      return `${n.label}${when ? ` · ${when}` : ''}: ${n.text}`;
    })
    .join('\n\n');
  return { latest: oneLine(items[0].text), full, count: items.length };
}

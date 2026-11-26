import type { DataSource, EntityManager } from 'typeorm';

/** Nombre visible del usuario para el historial (sobrevive al usuario). */
export async function resolveUserName(
  db: DataSource | EntityManager,
  userId: string | null,
): Promise<string> {
  if (!userId) return 'Desconocido';
  const [user] = await db.query<{ name: string; last_name: string | null }[]>(
    `SELECT name, last_name FROM users WHERE user_id = $1`,
    [userId],
  );
  return user
    ? [user.name, user.last_name].filter(Boolean).join(' ')
    : 'Desconocido';
}

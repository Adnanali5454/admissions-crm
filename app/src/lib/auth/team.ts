/**
 * Memberships whose leads a team-scope reader may see, as a SQL subquery of membership ids.
 * `ref` is the bound parameter holding the reader's membership id, for example "$3".
 *
 * Two routes lead there: people who report to the reader, and members of any group the reader
 * heads, including every group below it. The reader's own leads are added by the caller.
 */
export function teamMembersSql(ref: string): string {
  return `(
    SELECT id FROM user_org_memberships WHERE manager_membership_id = ${ref}
    UNION
    SELECT gm.membership_id FROM group_members gm WHERE gm.group_id IN (
      WITH RECURSIVE t(id) AS (
        SELECT group_id FROM group_heads WHERE membership_id = ${ref}
        UNION
        SELECT g.id FROM groups g JOIN t ON g.parent_id = t.id
      ) SELECT id FROM t)
  )`;
}

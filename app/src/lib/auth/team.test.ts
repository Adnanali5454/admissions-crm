import { test } from 'node:test';
import assert from 'node:assert/strict';
import { teamMembersSql } from './team';

test('team reach covers reports and members of every group below one the reader heads', () => {
  const sql = teamMembersSql('$4');
  for (const part of ['manager_membership_id = $4', 'FROM group_heads WHERE membership_id = $4', 'JOIN t ON g.parent_id = t.id', 'FROM group_members']) {
    assert.ok(sql.includes(part), part);
  }
});

test('team reach only ever uses the placeholder it was given', () => {
  assert.ok(teamMembersSql('$9').match(/\$\d+/g)!.every((m) => m === '$9'));
});

test('team reach is one balanced parenthesised list, so it can sit after IN', () => {
  const sql = teamMembersSql('$1');
  assert.equal(sql.trim()[0], '(');
  assert.equal((sql.match(/\(/g) ?? []).length, (sql.match(/\)/g) ?? []).length);
});

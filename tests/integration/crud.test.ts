import { authIntegration } from '../helpers/auth-integration.js';

// Exercise valid empty creates through generated routes and real PostgreSQL.
authIntegration([
  'empty_server_only_create_persists_owner',
  'empty_all_optional_create_persists_nulls',
  'empty_required_create_and_patch_are_rejected',
], 'crud-empty-create', spec => {
  const project = spec.resources.find(r => r.name === 'Project')!;
  project.fields = project.fields.filter(f => ['id', 'ownerId'].includes(f.name));
  project.operations = [{ operation: 'create', enabled: true, inputFields: [], outputFields: ['id'] }];
  project.permissions = project.permissions.filter(p => p.operation === 'create');
  project.filters = []; project.sorts = []; project.checks = [];
  const tag = spec.resources.find(r => r.name === 'Tag')!;
  for (const field of tag.fields) {
    if (!['id', 'ownerId'].includes(field.name)) field.required = false;
  }
}, { fixture: 'fixtures/specs/projects-and-notes.json', harness: 'tests/helpers/crud-acceptance.mjs',
  evidence: '.superpowers/sdd/2026-11-17-backend-automation/task-9-fix1-evidence' });
authIntegration([
  'updates_and_deletes_owned_note', 'omitted_operation_has_no_route', 'pagination_has_upper_bound',
  'unknown_filter_sort_and_input_are_rejected', 'foreign_key_failure_is_controlled',
  'cannot_attach_another_users_parent', 'transaction_rolls_back_invariant_failure',
  'unique_conflict_has_consistent_error', 'role_and_owner_checks_apply_to_all_operations',
  'body_boundaries_and_partial_updates', 'typed_scalar_inputs_filters_and_sort', 'non_list_query_and_body_shapes_are_rejected', 'concurrent_invariant_writes_never_exceed_capacity',
], 'crud', undefined, { fixture: 'fixtures/specs/projects-and-notes.json', harness: 'tests/helpers/crud-acceptance.mjs',
  evidence: '.superpowers/sdd/2026-11-17-backend-automation/task-9-evidence' });

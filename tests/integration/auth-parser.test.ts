import { authIntegration } from '../helpers/auth-integration.js';
authIntegration(['malformed_auth_credentials_are_private_at_parser_boundary', 'password_is_argon2id_hash', 'auth_responses_and_logs_omit_hashes'], 'final-auth-parser', undefined, { evidence: '.acceptance/final-fix-evidence' });

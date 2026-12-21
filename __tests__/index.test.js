const core = require('@actions/core');
const axios = require('axios');
const { run } = require('../src/main');
const { generateEmailBody } = require('../src/templates');
const { toApiContentType, formatSender } = require('../src/utils');

// Mock dependencies
jest.mock('@actions/core');
jest.mock('axios');

describe('Elastic Email GitHub Action - Modular Structure', () => {

    beforeEach(() => {
        jest.clearAllMocks();

        // Set default environment variables
        process.env.GITHUB_REPOSITORY = 'user/repo';
        process.env.GITHUB_WORKFLOW = 'CI';
        process.env.GITHUB_RUN_ID = '123456';
        process.env.GITHUB_SERVER_URL = 'https://github.com';
        process.env.GITHUB_ACTOR = 'testuser';
        process.env.GITHUB_REF = 'refs/heads/main';
    });

    describe('Template Generation', () => {
        it('should generate HTML email body for success status', () => {
            const body = generateEmailBody('success', 'HTML');
            expect(body).toContain('SUCCESS');
            expect(body).toContain('user/repo');
            expect(body).toContain('#28a745');
        });

        it('should generate plain text email body', () => {
            const body = generateEmailBody('success', 'PlainText');
            expect(body).toContain('Workflow SUCCESS');
            expect(body).not.toContain('<html>');
        });
    });

    describe('API v5 helpers', () => {
        it('should map body_type to the v5 ContentType', () => {
            expect(toApiContentType('HTML')).toBe('Html');
            expect(toApiContentType('html')).toBe('Html');
            expect(toApiContentType('PlainText')).toBe('PlainText');
            expect(toApiContentType('plaintext')).toBe('PlainText');
        });

        it('should build the From value', () => {
            expect(formatSender('a@example.com', '')).toBe('a@example.com');
            expect(formatSender('a@example.com', 'CI Bot')).toBe('CI Bot <a@example.com>');
            expect(formatSender('a@example.com', 'Acme, Inc.')).toBe('"Acme, Inc." <a@example.com>');
            expect(formatSender('a@example.com', 'The "CI" Bot')).toBe('"The \\"CI\\" Bot" <a@example.com>');
        });
    });

    describe('Core Execution (run)', () => {
        beforeEach(() => {
            core.getInput.mockImplementation((name) => {
                const inputs = {
                    'api_key': 'test-api-key-123',
                    'to': 'recipient@example.com',
                    'subject': 'Test Notification',
                    'status': 'success',
                    'body_type': 'HTML',
                    'from_email': 'sender@example.com'
                };
                return inputs[name] || '';
            });

            axios.post.mockResolvedValue({
                data: {
                    state: 'Pending',
                    data: { TransactionId: 'test-id-123', MessageId: 'msg-id-456' },
                    blockers: [],
                    next_steps: [],
                    agent_notes: [],
                    locale: 'en'
                }
            });
        });

        it('should execute successfully with valid inputs', async () => {
            await run();

            expect(axios.post).toHaveBeenCalledWith(
                'https://api.elasticemail.com/v5/emails/transactional',
                expect.objectContaining({
                    Recipients: { To: ['recipient@example.com'] },
                    Content: expect.objectContaining({
                        From: 'GitHub Actions <sender@example.com>',
                        Body: [expect.objectContaining({ ContentType: 'Html' })]
                    })
                }),
                expect.objectContaining({
                    headers: expect.objectContaining({ 'X-Auth-Token': 'test-api-key-123' }),
                    timeout: 30000
                })
            );

            const payload = axios.post.mock.calls[0][1];
            expect(payload.Content).not.toHaveProperty('FromName');

            expect(core.info).toHaveBeenCalledWith('Email sent. Transaction ID: test-id-123');
            expect(core.setOutput).toHaveBeenCalledWith('message_id', 'test-id-123');
        });

        it('should handle multi-recipient list', async () => {
            core.getInput.mockImplementation((name) => {
                if (name === 'to') return 'alice@example.com, bob@example.com';
                const inputs = {
                    'api_key': 'key',
                    'subject': 'Sub',
                    'status': 'success',
                    'from_email': 'sender@example.com'
                };
                return inputs[name] || '';
            });

            await run();

            expect(axios.post).toHaveBeenCalledWith(
                expect.any(String),
                expect.objectContaining({
                    Recipients: { To: ['alice@example.com', 'bob@example.com'] }
                }),
                expect.any(Object)
            );
        });

        it('should fail if required inputs are missing', async () => {
            core.getInput.mockImplementation((name) => (name === 'api_key' ? '' : 'test'));

            await expect(run()).rejects.toThrow('Api key cannot be empty');
            expect(core.setFailed).toHaveBeenCalledWith('Api key cannot be empty');
        });

        it('should send PlainText bodies with the v5 ContentType', async () => {
            core.getInput.mockImplementation((name) => {
                const inputs = {
                    'api_key': 'key',
                    'to': 'recipient@example.com',
                    'subject': 'Sub',
                    'status': 'failure',
                    'body_type': 'PlainText',
                    'from_email': 'sender@example.com',
                    'from_name': 'Deployment Bot'
                };
                return inputs[name] || '';
            });

            await run();

            const payload = axios.post.mock.calls[0][1];
            expect(payload.Content.Body[0].ContentType).toBe('PlainText');
            expect(payload.Content.Body[0].Content).toContain('Workflow FAILURE');
            expect(payload.Content.From).toBe('Deployment Bot <sender@example.com>');
        });

        it('should fall back to MessageId when there is no TransactionId', async () => {
            axios.post.mockResolvedValue({ data: { state: 'Pending', data: { MessageId: 'msg-only' } } });

            await run();

            expect(core.setOutput).toHaveBeenCalledWith('message_id', 'msg-only');
        });

        it('should handle API authentication error (401)', async () => {
            axios.post.mockRejectedValue({
                response: {
                    status: 401,
                    data: {
                        type: 'https://elasticemail.com/developers/api/errors/unauthenticated',
                        title: 'A valid, unexpired API key is required.',
                        status: 401,
                        detail: 'The API key in the X-Auth-Token header is not recognised.',
                        code: 'unauthenticated'
                    }
                }
            });

            await expect(run()).rejects.toThrow(
                'Invalid API key. Please check your ELASTIC_EMAIL_API_KEY secret. ' +
                '(unauthenticated: The API key in the X-Auth-Token header is not recognised.)'
            );
            expect(core.error).toHaveBeenCalled();
        });

        it('should surface the problem code and detail (403)', async () => {
            axios.post.mockRejectedValue({
                response: {
                    status: 403,
                    data: {
                        title: 'The account may only send from verified addresses, and this address is not verified.',
                        status: 403,
                        detail: 'sender@example.com is not verified.',
                        code: 'sender_not_verified'
                    }
                }
            });

            await expect(run()).rejects.toThrow('API error (403): sender_not_verified: sender@example.com is not verified.');
            expect(core.setFailed).toHaveBeenCalledWith('API error (403): sender_not_verified: sender@example.com is not verified.');
        });

        it('should use the problem title when there is no detail (400)', async () => {
            axios.post.mockRejectedValue({
                response: {
                    status: 400,
                    data: { title: 'One or more request values are missing or invalid.', status: 400, code: 'validation_failed' }
                }
            });

            await expect(run()).rejects.toThrow('Bad request: validation_failed: One or more request values are missing or invalid.');
        });

        it('should keep the raw body for non-JSON errors (504)', async () => {
            axios.post.mockRejectedValue({
                response: { status: 504, data: '<html>504 Gateway Time-out</html>' }
            });

            await expect(run()).rejects.toThrow('API error (504): "<html>504 Gateway Time-out</html>"');
        });

        it('should handle network errors', async () => {
            axios.post.mockRejectedValue({
                request: {},
                message: 'Network error'
            });

            await expect(run()).rejects.toThrow('Network error: Unable to reach Elastic Email API');
        });
    });
});

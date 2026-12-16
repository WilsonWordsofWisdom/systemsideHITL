// The HGK conformance suite's attestation key, trusted only while test mode is on
// (HGK-Approver APR-8 item 4). It is the public key of Chrome's virtual authenticator, which
// attests with the same key on every run; its private key is public (it is in Chromium), so
// it must never be trusted in production. Copied from the kit's
// conformance/fixtures/test-attestation-key.pem.
export const TEST_ATTESTATION_ANCHOR = {
  name: "hgk-conformance-test-key",
  publicKeyPem: `-----BEGIN PUBLIC KEY-----
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEjWF+ZclQjmS8xWc6yCpnmdo8FEZo
LCWMRj//31jf0vo+bDeLU9eVxKTf+0GZ7deGLyOrrwIDtLiRG6BWmZThAQ==
-----END PUBLIC KEY-----
`,
};

# Security Policy

Please report security issues privately through GitHub's "Report a vulnerability" feature on this repository (Security tab), not in a public issue. Include the affected version, steps to reproduce and the impact. You can expect an initial reply within a few days.

Vesper stores optional provider keys in the OS keychain when available, otherwise in files under `~/.vesper/keys/` restricted to the current user. Keys are sent only to the provider they belong to.

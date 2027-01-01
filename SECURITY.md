# Security

Spaceship Racer is deployed on Terra Classic mainnet. The contracts have not
been independently audited. See [deployment details](docs/STATUS.md).

Report suspected vulnerabilities through this repository's **Security → Report a
vulnerability** feature. If private reporting is unavailable, contact the
maintainer through the GitHub profile rather than publishing exploit details.

Include affected components/commits, impact and a minimal reproduction on an
isolated testnet. Do not test against mainnet or the hosted alpha, drain assets, publish
secrets or modify another player's state.

The server is not intended to receive player private keys. Local fixture
mnemonics appearing in tests are intentionally public and must never hold real
assets. Live deployment keys, access-control lists, databases and historical
operator recovery files are not part of this repository.

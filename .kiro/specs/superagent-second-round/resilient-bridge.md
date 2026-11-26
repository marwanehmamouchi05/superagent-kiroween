# Resilient Bridge

Pair several operator-approved network addresses with one Station fingerprint. A Station may be reachable over wired or wireless LAN, the WAN, a cellular hotspot, a VPN, or a Bluetooth Personal Area Network. Each network must already provide an IP route to the Station. Route priority follows the configured order.

## Requirements

- Existing peer records with a single Bridge endpoint continue to work. A peer can add up to three distinct backup origins in `bridgeAlternates`. Validate every origin with the existing Bridge HTTPS and loopback rules. Bridge routes and Lighthouse gateway settings are independent.
- When an origin is unreachable, verify the same Station identity on a backup origin before sending any mission request there. A reachable route that fails identity or signature checks stops the connection. Signed application rejections remain authoritative.
- A visit, return or resolution retries the exact sealed capsule after transport failure. The transfer ID, recipient key and Passport remain the same. Reuse the receiver's recorded acceptance when a reply was lost. A route change grants no Visa, capability or execution authority.
- Read-only operator requests may retry on a backup route after a lost reply. A mutating operator request may use an alternate verified before sending. After uncertain delivery, leave retry or reconciliation to the existing durable workflow. Do not replay model chunk deposits or legacy work deposits in the transport layer.
- Save the approved Bridge addresses with a prepared capsule so send and resolution continue after restart. When all routes fail, leave the sealed departure and checkpoint available for existing recovery. Bridge reachability cannot substitute for a Lighthouse lease.
- Operators can include backup addresses in a peer identity file, inspect them when pairing, and check which address answers under the paired fingerprint. Existing peer and mission records remain valid.

## Acceptance

1. With a dead primary transport, a live backup serves discovery, Visa negotiation and the actual capsule. The result verifies under the original Passport and mission.
2. Drop a reply after durably accepting a visit. The backup returns the receipt for the same capsule. No duplicate visit, restore or authority change appears.
3. Return a valid response from a different Station identity, or an authentic denial from the correct Station. Report the error without sending the protected operation to another route.
4. Drop a mutating operator reply after reception. The transport does not send a second mutation. Drop a read-only reply and verify that the same query succeeds through the backup.
5. Reject invalid or duplicate origins. Preserve 2.0.2 single-origin peers and saved capsule behavior. Run the focused tests from a clean package and run the current regression suite.
6. Record whether links are real physical links or controlled local listeners. Bluetooth testing requires an available paired PAN with both endpoints reachable.

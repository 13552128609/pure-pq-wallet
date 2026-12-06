module github.com/wanchain/pure-pq-wallet

go 1.25.5

require (
	github.com/wanchain/pure-pq-chain v0.0.0
	golang.org/x/text v0.41.0
)

require (
	github.com/cloudflare/circl v1.6.5 // indirect
	github.com/ethereum/go-ethereum v1.17.11 // indirect
	github.com/holiman/uint256 v1.3.2 // indirect
	golang.org/x/crypto v0.55.0 // indirect
	golang.org/x/sys v0.47.0 // indirect
)

// The chain repo is not published as a module yet; build against the sibling checkout.
replace github.com/wanchain/pure-pq-chain => ../pure-pq-chain

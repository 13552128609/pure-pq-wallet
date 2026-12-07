package ur

import (
	"errors"
	"hash/crc32"
	"math"
	"slices"

	"github.com/fxamacker/cbor/v2"
)

// Part is one fountain-coded fragment, CBOR [seqNum, seqLen, messageLen, checksum, data].
type Part struct {
	_          struct{} `cbor:",toarray"`
	SeqNum     uint32
	SeqLen     int
	MessageLen int
	Checksum   uint32
	Data       []byte
}

func (p *Part) cbor() []byte {
	b, err := cbor.Marshal(p)
	if err != nil {
		panic(err)
	}
	return b
}

func nominalFragmentLength(messageLen, minLen, maxLen int) int {
	maxCount := messageLen / minLen
	fragLen := messageLen
	for count := 1; count <= maxCount; count++ {
		fragLen = int(math.Ceil(float64(messageLen) / float64(count)))
		if fragLen <= maxLen {
			break
		}
	}
	return fragLen
}

func partition(message []byte, fragLen int) [][]byte {
	var out [][]byte
	for i := 0; i < len(message); i += fragLen {
		f := make([]byte, fragLen)
		copy(f, message[i:min(i+fragLen, len(message))])
		out = append(out, f)
	}
	return out
}

// FountainEncoder produces an endless stream of parts; any seqLen-ish of them
// (a few more when some are lost) reconstruct the message.
type FountainEncoder struct {
	messageLen int
	checksum   uint32
	fragLen    int
	fragments  [][]byte
	seqNum     uint32
}

// NewFountainEncoder splits message into fragments of at most maxFragLen bytes.
func NewFountainEncoder(message []byte, maxFragLen int) *FountainEncoder {
	const minFragLen = 10
	fl := nominalFragmentLength(len(message), minFragLen, maxFragLen)
	return &FountainEncoder{messageLen: len(message), checksum: crc32.ChecksumIEEE(message), fragLen: fl, fragments: partition(message, fl)}
}

func (e *FountainEncoder) SeqLen() int { return len(e.fragments) }

// NextPart returns the next part (seqNum 1, 2, ...).
func (e *FountainEncoder) NextPart() *Part {
	e.seqNum++
	data := make([]byte, e.fragLen)
	for _, i := range chooseFragments(e.seqNum, len(e.fragments), e.checksum) {
		for j := range data {
			data[j] ^= e.fragments[i][j]
		}
	}
	return &Part{SeqNum: e.seqNum, SeqLen: len(e.fragments), MessageLen: e.messageLen, Checksum: e.checksum, Data: data}
}

// FountainDecoder collects parts (in any order, with repeats and losses) until
// the message is complete.
type FountainDecoder struct {
	seqLen, messageLen, fragLen int
	checksum                    uint32
	have                        map[int][]byte   // solved fragments
	mixed                       map[string]mixed // pending mixed parts keyed by index set
	result                      []byte
	received                    int
}

type mixed struct {
	idx  []int
	data []byte
}

var ErrInconsistent = errors.New("ur: part does not belong to this message")

func key(idx []int) string {
	b := make([]byte, 0, len(idx)*2)
	for _, i := range idx {
		b = append(b, byte(i>>8), byte(i))
	}
	return string(b)
}

// Receive adds a part; it returns true once the message is complete.
func (d *FountainDecoder) Receive(p *Part) (bool, error) {
	if d.result != nil {
		return true, nil
	}
	if p.SeqLen <= 0 || p.MessageLen <= 0 || len(p.Data) == 0 || p.SeqLen > 10000 {
		return false, ErrInconsistent
	}
	if d.have == nil {
		d.seqLen, d.messageLen, d.checksum, d.fragLen = p.SeqLen, p.MessageLen, p.Checksum, len(p.Data)
		if d.fragLen*d.seqLen < d.messageLen {
			return false, ErrInconsistent
		}
		d.have = map[int][]byte{}
		d.mixed = map[string]mixed{}
	} else if p.SeqLen != d.seqLen || p.MessageLen != d.messageLen || p.Checksum != d.checksum || len(p.Data) != d.fragLen {
		return false, ErrInconsistent
	}
	d.received++
	idx := chooseFragments(p.SeqNum, d.seqLen, d.checksum)
	slices.Sort(idx)
	d.process(mixed{idx, append([]byte(nil), p.Data...)})
	if len(d.have) == d.seqLen {
		msg := make([]byte, 0, d.seqLen*d.fragLen)
		for i := range d.seqLen {
			msg = append(msg, d.have[i]...)
		}
		msg = msg[:d.messageLen]
		if crc32.ChecksumIEEE(msg) != d.checksum {
			return false, ErrChecksum
		}
		d.result = msg
		return true, nil
	}
	return false, nil
}

// process reduces a part by known fragments and propagates new solutions.
func (d *FountainDecoder) process(m mixed) {
	queue := []mixed{m}
	for len(queue) > 0 {
		cur := queue[0]
		queue = queue[1:]
		cur = d.reduceKnown(cur)
		switch len(cur.idx) {
		case 0:
			continue
		case 1:
			if _, ok := d.have[cur.idx[0]]; ok {
				continue
			}
			d.have[cur.idx[0]] = cur.data
			// Any pending mixed part containing this index can now be reduced.
			for k, pm := range d.mixed {
				if slices.Contains(pm.idx, cur.idx[0]) {
					delete(d.mixed, k)
					queue = append(queue, pm)
				}
			}
		default:
			k := key(cur.idx)
			if _, ok := d.mixed[k]; ok {
				continue
			}
			// Reduce by (and reduce) other pending parts that are subsets.
			for k2, pm := range d.mixed {
				if isSubset(pm.idx, cur.idx) {
					cur = xorParts(cur, pm)
				} else if isSubset(cur.idx, pm.idx) {
					delete(d.mixed, k2)
					queue = append(queue, xorParts(pm, cur))
				}
			}
			if len(cur.idx) <= 1 {
				queue = append(queue, cur)
				continue
			}
			d.mixed[key(cur.idx)] = cur
		}
	}
}

func (d *FountainDecoder) reduceKnown(m mixed) mixed {
	out := mixed{data: append([]byte(nil), m.data...)}
	for _, i := range m.idx {
		if f, ok := d.have[i]; ok {
			for j := range out.data {
				out.data[j] ^= f[j]
			}
		} else {
			out.idx = append(out.idx, i)
		}
	}
	return out
}

// xorParts returns a minus b (b.idx ⊂ a.idx).
func xorParts(a, b mixed) mixed {
	out := mixed{data: append([]byte(nil), a.data...)}
	for j := range out.data {
		out.data[j] ^= b.data[j]
	}
	for _, i := range a.idx {
		if !slices.Contains(b.idx, i) {
			out.idx = append(out.idx, i)
		}
	}
	return out
}

func isSubset(a, b []int) bool {
	if len(a) >= len(b) {
		return false
	}
	for _, i := range a {
		if !slices.Contains(b, i) {
			return false
		}
	}
	return true
}

// Message returns the decoded message once complete.
func (d *FountainDecoder) Message() []byte { return d.result }

// Progress reports solved fragments, expected fragments and parts received.
func (d *FountainDecoder) Progress() (solved, total, received int) {
	return len(d.have), d.seqLen, d.received
}

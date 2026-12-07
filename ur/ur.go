// Package ur implements Uniform Resources (BCR-2020-005): CBOR payloads as
// "ur:<type>/<bytewords>" strings, split into fountain-coded parts
// "ur:<type>/<seq>-<len>/<bytewords>" for animated QR codes.
package ur

import (
	"errors"
	"fmt"
	"strconv"
	"strings"

	"github.com/fxamacker/cbor/v2"
)

var ErrFormat = errors.New("ur: malformed UR")

// Encoder produces the QR frames for one payload.
type Encoder struct {
	typ    string
	cbor   []byte
	single bool
	f      *FountainEncoder
}

// NewEncoder encodes payload (already CBOR) of the given UR type.
func NewEncoder(typ string, payloadCBOR []byte, maxFragLen int) *Encoder {
	f := NewFountainEncoder(payloadCBOR, maxFragLen)
	return &Encoder{typ: typ, cbor: payloadCBOR, single: f.SeqLen() == 1, f: f}
}

// SeqLen is the number of fragments; frames beyond it are mixed (redundant).
func (e *Encoder) SeqLen() int { return e.f.SeqLen() }

// NextPart returns the next UR string to display.
func (e *Encoder) NextPart() string {
	p := e.f.NextPart()
	if e.single {
		return "ur:" + e.typ + "/" + EncodeMinimal(e.cbor)
	}
	return fmt.Sprintf("ur:%s/%d-%d/%s", e.typ, p.SeqNum, p.SeqLen, EncodeMinimal(p.cbor()))
}

// Decoder accepts UR strings (single or multipart) for one expected type.
type Decoder struct {
	typ    string
	f      FountainDecoder
	result []byte
}

// NewDecoder expects URs of type typ ("" accepts the first type seen).
func NewDecoder(typ string) *Decoder { return &Decoder{typ: typ} }

// Receive adds one scanned string; it returns true when the payload is complete.
func (d *Decoder) Receive(s string) (bool, error) {
	if d.result != nil {
		return true, nil
	}
	s = strings.ToLower(strings.TrimSpace(s))
	rest, ok := strings.CutPrefix(s, "ur:")
	if !ok {
		return false, ErrFormat
	}
	parts := strings.Split(rest, "/")
	if len(parts) < 2 || len(parts) > 3 {
		return false, ErrFormat
	}
	if d.typ == "" {
		d.typ = parts[0]
	} else if parts[0] != d.typ {
		return false, fmt.Errorf("ur: expected type %q, got %q", d.typ, parts[0])
	}
	if len(parts) == 2 {
		b, err := DecodeMinimal(parts[1])
		if err != nil {
			return false, err
		}
		d.result = b
		return true, nil
	}
	seq := strings.SplitN(parts[1], "-", 2)
	if len(seq) != 2 {
		return false, ErrFormat
	}
	n, err1 := strconv.ParseUint(seq[0], 10, 32)
	l, err2 := strconv.Atoi(seq[1])
	if err1 != nil || err2 != nil || n == 0 || l <= 0 {
		return false, ErrFormat
	}
	b, err := DecodeMinimal(parts[2])
	if err != nil {
		return false, err
	}
	var p Part
	if err := cbor.Unmarshal(b, &p); err != nil {
		return false, ErrFormat
	}
	if uint64(p.SeqNum) != n || p.SeqLen != l {
		return false, ErrFormat
	}
	done, err := d.f.Receive(&p)
	if err != nil {
		return false, err
	}
	if done {
		d.result = d.f.Message()
	}
	return done, nil
}

// Type is the UR type being decoded.
func (d *Decoder) Type() string { return d.typ }

// Result is the payload CBOR once complete.
func (d *Decoder) Result() []byte { return d.result }

// Progress returns (solved fragments, total fragments); total is 1 for single-part.
func (d *Decoder) Progress() (int, int) {
	if d.result != nil && d.f.seqLen == 0 {
		return 1, 1
	}
	s, t, _ := d.f.Progress()
	return s, t
}

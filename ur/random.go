package ur

// Deterministic randomness shared by every UR fountain encoder and decoder
// (BCR-2020-005): xoshiro256** seeded from SHA-256, a Vose alias sampler and
// a Fisher–Yates shuffle, ported from the Blockchain Commons C++ reference
// (bc-ur, BSD-2-Clause Plus Patent License, © 2020 Blockchain Commons, LLC).

import (
	"crypto/sha256"
	"encoding/binary"
	"math/bits"
)

type xoshiro struct{ s [4]uint64 }

func newXoshiro(seed []byte) *xoshiro {
	d := sha256.Sum256(seed)
	var x xoshiro
	for i := range 4 {
		x.s[i] = binary.BigEndian.Uint64(d[8*i:])
	}
	return &x
}

func (x *xoshiro) next() uint64 {
	s := &x.s
	result := bits.RotateLeft64(s[1]*5, 7) * 9
	t := s[1] << 17
	s[2] ^= s[0]
	s[3] ^= s[1]
	s[1] ^= s[2]
	s[0] ^= s[3]
	s[2] ^= t
	s[3] = bits.RotateLeft64(s[3], 45)
	return result
}

func (x *xoshiro) nextDouble() float64 { return float64(x.next()) / 18446744073709551616.0 }

func (x *xoshiro) nextInt(low, high uint64) uint64 {
	return uint64(x.nextDouble()*float64(high-low+1)) + low
}

func (x *xoshiro) nextData(n int) []byte {
	out := make([]byte, n)
	for i := range out {
		out[i] = byte(x.nextInt(0, 255))
	}
	return out
}

// sampler is Vose's alias method, exactly as the reference builds it.
type sampler struct {
	probs   []float64
	aliases []int
}

func newSampler(probs []float64) *sampler {
	n := len(probs)
	sum := 0.0
	for _, p := range probs {
		sum += p
	}
	P := make([]float64, n)
	for i, p := range probs {
		P[i] = p * float64(n) / sum
	}
	var S, L []int
	for i := n - 1; i >= 0; i-- {
		if P[i] < 1 {
			S = append(S, i)
		} else {
			L = append(L, i)
		}
	}
	pr := make([]float64, n)
	al := make([]int, n)
	for len(S) > 0 && len(L) > 0 {
		a := S[len(S)-1]
		S = S[:len(S)-1]
		g := L[len(L)-1]
		L = L[:len(L)-1]
		pr[a] = P[a]
		al[a] = g
		P[g] += P[a] - 1
		if P[g] < 1 {
			S = append(S, g)
		} else {
			L = append(L, g)
		}
	}
	for _, g := range L {
		pr[g] = 1
	}
	for _, a := range S {
		pr[a] = 1
	}
	return &sampler{pr, al}
}

func (s *sampler) next(rng *xoshiro) int {
	r1 := rng.nextDouble()
	r2 := rng.nextDouble()
	i := int(float64(len(s.probs)) * r1)
	if r2 < s.probs[i] {
		return i
	}
	return s.aliases[i]
}

func shuffled(items []int, rng *xoshiro) []int {
	remaining := append([]int(nil), items...)
	out := make([]int, 0, len(items))
	for len(remaining) > 0 {
		i := rng.nextInt(0, uint64(len(remaining)-1))
		out = append(out, remaining[i])
		remaining = append(remaining[:i], remaining[i+1:]...)
	}
	return out
}

func chooseDegree(seqLen int, rng *xoshiro) int {
	probs := make([]float64, seqLen)
	for i := range probs {
		probs[i] = 1 / float64(i+1)
	}
	return newSampler(probs).next(rng) + 1
}

// chooseFragments returns the fragment indexes mixed into part seqNum.
func chooseFragments(seqNum uint32, seqLen int, checksum uint32) []int {
	if int(seqNum) <= seqLen {
		return []int{int(seqNum) - 1}
	}
	var seed [8]byte
	binary.BigEndian.PutUint32(seed[:4], seqNum)
	binary.BigEndian.PutUint32(seed[4:], checksum)
	rng := newXoshiro(seed[:])
	degree := chooseDegree(seqLen, rng)
	idx := make([]int, seqLen)
	for i := range idx {
		idx[i] = i
	}
	return shuffled(idx, rng)[:degree]
}

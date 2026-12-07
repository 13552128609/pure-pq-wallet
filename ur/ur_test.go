package ur

// Vectors from the Blockchain Commons C++ reference (bc-ur test/test.cpp).

import (
	"encoding/hex"
	"fmt"
	"hash/crc32"
	"math/rand"
	"slices"
	"strings"
	"testing"

	"github.com/fxamacker/cbor/v2"
)

func makeMessage(n int) []byte { return newXoshiro([]byte("Wolf")).nextData(n) }

func TestCRC(t *testing.T) {
	if got := hex.EncodeToString(crcBytes([]byte("Wolf"))); got != "598c84dc" {
		t.Fatalf("crc Wolf = %s", got)
	}
	if got := hex.EncodeToString(crcBytes([]byte("Hello, world!"))); got != "ebe6c6e6" {
		t.Fatalf("crc hello = %s", got)
	}
}

func TestRNG(t *testing.T) {
	rng := newXoshiro([]byte("Wolf"))
	want1 := []uint64{42, 81, 85, 8, 82, 84, 76, 73, 70, 88, 2, 74, 40, 48, 77, 54, 88, 7, 5, 88, 37, 25, 82, 13, 69, 59, 30, 39, 11, 82, 19, 99, 45, 87, 30, 15, 32, 22, 89, 44, 92, 77, 29, 78, 4, 92, 44, 68, 92, 69, 1, 42, 89, 50, 37, 84, 63, 34, 32, 3, 17, 62, 40, 98, 82, 89, 24, 43, 85, 39, 15, 3, 99, 29, 20, 42, 27, 10, 85, 66, 50, 35, 69, 70, 70, 74, 30, 13, 72, 54, 11, 5, 70, 55, 91, 52, 10, 43, 43, 52}
	for i, w := range want1 {
		if g := rng.next() % 100; g != w {
			t.Fatalf("rng1[%d] = %d want %d", i, g, w)
		}
	}
	var seed [4]byte
	c := crc32.ChecksumIEEE([]byte("Wolf"))
	seed[0], seed[1], seed[2], seed[3] = byte(c>>24), byte(c>>16), byte(c>>8), byte(c)
	rng = newXoshiro(seed[:])
	want2 := []uint64{88, 44, 94, 74, 0, 99, 7, 77, 68, 35, 47, 78, 19, 21, 50, 15, 42, 36, 91, 11}
	for i, w := range want2 {
		if g := rng.next() % 100; g != w {
			t.Fatalf("rng2[%d] = %d want %d", i, g, w)
		}
	}
	rng = newXoshiro([]byte("Wolf"))
	want3 := []uint64{6, 5, 8, 4, 10, 5, 7, 10, 4, 9, 10, 9, 7, 7, 1, 1, 2, 9, 9, 2, 6, 4, 5, 7, 8, 5, 4, 2, 3, 8}
	for i, w := range want3 {
		if g := rng.nextInt(1, 10); g != w {
			t.Fatalf("rng3[%d] = %d want %d", i, g, w)
		}
	}
	rng = newXoshiro([]byte("Wolf"))
	if h := hex.EncodeToString(rng.nextData(10)); h != "916ec65cf77cadf55cd7" {
		t.Fatalf("data1 %s", h)
	}
	if h := hex.EncodeToString(rng.nextData(10)); h != "f9cda1a1030026ddd42e" {
		t.Fatalf("data2 %s", h)
	}
}

func TestSamplerAndShuffle(t *testing.T) {
	s := newSampler([]float64{1, 2, 4, 8})
	rng := newXoshiro([]byte("Wolf"))
	want := []int{3, 3, 3, 3, 3, 3, 3, 0, 2, 3, 3, 3, 3, 1, 2, 2, 1, 3, 3, 2, 3, 3, 1, 1, 2, 1, 1, 3, 1, 3, 1, 2, 0, 2, 1, 0, 3, 3, 3, 1}
	for i, w := range want {
		if g := s.next(rng); g != w {
			t.Fatalf("sample[%d] = %d want %d", i, g, w)
		}
	}
	rng = newXoshiro([]byte("Wolf"))
	values := []int{1, 2, 3, 4, 5, 6, 7, 8, 9, 10}
	wantSh := [][]int{{6, 4, 9, 3, 10, 5, 7, 8, 1, 2}, {10, 8, 6, 5, 1, 2, 3, 9, 7, 4}, {6, 4, 5, 8, 9, 3, 2, 1, 7, 10}}
	for i, w := range wantSh {
		if g := shuffled(values, rng); !slices.Equal(g, w) {
			t.Fatalf("shuffle[%d] = %v want %v", i, g, w)
		}
	}
	// choose_degree over 11 fragments with per-nonce RNGs
	wantDeg := []int{11, 3, 6, 5, 2, 1, 2, 11, 1, 3, 9, 10, 10, 4, 2, 1, 1, 2, 1, 1}
	for nonce := 1; nonce <= len(wantDeg); nonce++ {
		if g := chooseDegree(11, newXoshiro([]byte(fmt.Sprintf("Wolf-%d", nonce)))); g != wantDeg[nonce-1] {
			t.Fatalf("degree[%d] = %d want %d", nonce, g, wantDeg[nonce-1])
		}
	}
}

func TestChooseFragments(t *testing.T) {
	msg := makeMessage(1024)
	if fl := nominalFragmentLength(len(msg), 10, 100); fl != 94 {
		t.Fatalf("fragment len %d", fl)
	}
	if nominalFragmentLength(12345, 1005, 1955) != 1764 || nominalFragmentLength(12345, 1005, 30000) != 12345 {
		t.Fatal("nominal fragment length")
	}
	sum := crc32.ChecksumIEEE(msg)
	want := [][]int{{0}, {1}, {2}, {3}, {4}, {5}, {6}, {7}, {8}, {9}, {10}, {9}, {2, 5, 6, 8, 9, 10}, {8}, {1, 5}, {1}, {0, 2, 4, 5, 8, 10}, {5}, {2}, {2}, {0, 1, 3, 4, 5, 7, 9, 10}, {0, 1, 2, 3, 5, 6, 8, 9, 10}, {0, 2, 4, 5, 7, 8, 9, 10}, {3, 5}, {4}, {0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10}, {0, 1, 3, 4, 5, 6, 7, 9, 10}, {6}, {5, 6}, {7}}
	for i, w := range want {
		g := chooseFragments(uint32(i+1), 11, sum)
		slices.Sort(g)
		if !slices.Equal(g, w) {
			t.Fatalf("fragments seq %d = %v want %v", i+1, g, w)
		}
	}
}

func TestFountainEncoderCBOR(t *testing.T) {
	e := NewFountainEncoder(makeMessage(256), 30)
	want := []string{
		"8501091901001a0167aa07581d916ec65cf77cadf55cd7f9cda1a1030026ddd42e905b77adc36e4f2d3c",
		"8502091901001a0167aa07581dcba44f7f04f2de44f42d84c374a0e149136f25b01852545961d55f7f7a",
		"8509091901001a0167aa07581d951e65305b56a3706e3e86eb01c803bbf915d80edcd64d4d0000000000",
		"850a091901001a0167aa07581d330f0f33a05eead4f331df229871bee733b50de71afd2e5a79f196de09",
		"850d091901001a0167aa07581d760be7ad1c6187902bbc04f539b9ee5eb8ea6833222edea36031306c01",
		"8514091901001a0167aa07581de055c2433562184fa71b4be94f262e200f01c6f74c284b0dc6fae6673f",
	}
	seqs := []int{1, 2, 9, 10, 13, 20}
	got := map[int]string{}
	for i := 1; i <= 20; i++ {
		got[i] = hex.EncodeToString(e.NextPart().cbor())
	}
	for i, s := range seqs {
		if got[s] != want[i] {
			t.Fatalf("part %d = %s\nwant      %s", s, got[s], want[i])
		}
	}
}

func TestBytewords(t *testing.T) {
	in := []byte{0, 1, 2, 128, 255}
	if g := EncodeStandard(in); g != "able acid also lava zoom jade need echo taxi" {
		t.Fatalf("standard %q", g)
	}
	if g := EncodeMinimal(in); g != "aeadaolazmjendeoti" {
		t.Fatalf("minimal %q", g)
	}
	if b, err := DecodeMinimal("aeadaolazmjendeoti"); err != nil || !slices.Equal(b, in) {
		t.Fatalf("decode %x %v", b, err)
	}
	if _, err := DecodeMinimal("aeadaolazojendeowf"); err == nil {
		t.Fatal("bad checksum accepted")
	}
	in2 := []byte{245, 215, 20, 198, 241, 235, 69, 59, 209, 205, 165, 18, 150, 158, 116, 135, 229, 212, 19, 159, 17, 37, 239, 240, 253, 11, 109, 191, 37, 242, 38, 120, 223, 41, 156, 189, 242, 254, 147, 204, 66, 163, 216, 175, 191, 72, 169, 54, 32, 60, 144, 230, 210, 137, 184, 197, 33, 113, 88, 14, 157, 31, 177, 46, 1, 115, 205, 69, 225, 150, 65, 235, 58, 144, 65, 240, 133, 69, 113, 247, 63, 53, 242, 165, 160, 144, 26, 13, 79, 237, 133, 71, 82, 69, 254, 165, 138, 41, 85, 24}
	wantStd := "yank toys bulb skew when warm free fair tent swan open brag mint noon jury list view tiny brew note body data webs what zinc bald join runs data whiz days keys user diet news ruby whiz zone menu surf flew omit trip pose runs fund part even crux fern math visa tied loud redo silk curl jugs hard beta next cost puma drum acid junk swan free very mint flap warm fact math flap what limp free jugs yell fish epic whiz open numb math city belt glow wave limp fuel grim free zone open love diet gyro cats fizz holy city puff"
	if g := EncodeStandard(in2); g != wantStd {
		t.Fatalf("standard2 %q", g)
	}
	wantMin := "yktsbbswwnwmfefrttsnonbgmtnnjyltvwtybwnebydawswtzcbdjnrsdawzdsksurdtnsrywzzemusffwottppersfdptencxfnmhvatdldroskcljshdbantctpadmadjksnfevymtfpwmftmhfpwtlpfejsylfhecwzonnbmhcybtgwwelpflgmfezeonledtgocsfzhycypf"
	if g := EncodeMinimal(in2); g != wantMin {
		t.Fatalf("minimal2 %q", g)
	}
}

func bytesURCBOR(n int) []byte {
	b, _ := cbor.Marshal(makeMessage(n))
	return b
}

func TestSinglePartUR(t *testing.T) {
	e := NewEncoder("bytes", bytesURCBOR(50), 1000)
	want := "ur:bytes/hdeymejtswhhylkepmykhhtsytsnoyoyaxaedsuttydmmhhpktpmsrjtgwdpfnsboxgwlbaawzuefywkdplrsrjynbvygabwjldapfcsdwkbrkch"
	if g := e.NextPart(); g != want {
		t.Fatalf("single part %s", g)
	}
	d := NewDecoder("bytes")
	if done, err := d.Receive(want); !done || err != nil || !slices.Equal(d.Result(), bytesURCBOR(50)) {
		t.Fatalf("decode single: %v %v", done, err)
	}
}

func TestMultipartUR(t *testing.T) {
	e := NewEncoder("bytes", bytesURCBOR(256), 30)
	want := map[int]string{
		1:  "ur:bytes/1-9/lpadascfadaxcywenbpljkhdcahkadaemejtswhhylkepmykhhtsytsnoyoyaxaedsuttydmmhhpktpmsrjtdkgslpgh",
		2:  "ur:bytes/2-9/lpaoascfadaxcywenbpljkhdcagwdpfnsboxgwlbaawzuefywkdplrsrjynbvygabwjldapfcsgmghhkhstlrdcxaefz",
		9:  "ur:bytes/9-9/lpasascfadaxcywenbpljkhdcajskecpmdckihdyhphfotjojtfmlnwmadspaxrkytbztpbauotbgtgtaeaevtgavtny",
		10: "ur:bytes/10-9/lpbkascfadaxcywenbpljkhdcahkadaemejtswhhylkepmykhhtsytsnoyoyaxaedsuttydmmhhpktpmsrjtwdkiplzs",
		12: "ur:bytes/12-9/lpbnascfadaxcywenbpljkhdcarllaluzmdmgstospeyiefmwejlwtpedamktksrvlcygmzemovovllarodtmtbnptrs",
		20: "ur:bytes/20-9/lpbbascfadaxcywenbpljkhdcayapmrleeleaxpasfrtrdkncffwjyjzgyetdmlewtkpktgllepfrltataztksmhkbot",
	}
	for i := 1; i <= 20; i++ {
		g := e.NextPart()
		if w, ok := want[i]; ok && g != w {
			t.Fatalf("part %d\n got %s\nwant %s", i, g, w)
		}
	}
}

// Decoding from random subsets and orders, with losses, recovers the message.
func TestFountainRoundTrip(t *testing.T) {
	r := rand.New(rand.NewSource(1))
	for _, n := range []int{1, 50, 259, 8000, 32767} {
		payload := makeMessage(n)
		e := NewEncoder("pq-test", payload, 200)
		d := NewDecoder("pq-test")
		sent := 0
		for done := false; !done; {
			p := e.NextPart()
			sent++
			if sent > 20*e.SeqLen()+20 {
				t.Fatalf("n=%d did not converge after %d parts", n, sent)
			}
			if r.Intn(3) == 0 { // drop a third of the frames
				continue
			}
			var err error
			done, err = d.Receive(strings.ToUpper(p))
			if err != nil {
				t.Fatal(err)
			}
		}
		if !slices.Equal(d.Result(), payload) {
			t.Fatalf("n=%d payload mismatch", n)
		}
		t.Logf("n=%d: %d fragments, %d frames shown (1/3 dropped)", n, e.SeqLen(), sent)
	}
	if _, err := NewDecoder("pq-a").Receive("ur:pq-b/aeadaolazmjendeoti"); err == nil {
		t.Fatal("wrong type accepted")
	}
}

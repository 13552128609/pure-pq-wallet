package ur

import (
	"encoding/binary"
	"errors"
	"hash/crc32"
	"strings"
)

// The 256 Bytewords (BCR-2020-012). Minimal style uses each word's first and
// last letter; the list is chosen so these pairs are unique.
const wordList = "able acid also apex aqua arch atom aunt away axis back bald barn belt beta bias blue body brag brew bulb buzz calm cash cats chef city claw code cola cook cost crux curl cusp cyan dark data days deli dice diet door down draw drop drum dull duty each easy echo edge epic even exam exit eyes fact fair fern figs film fish fizz flap flew flux foxy free frog fuel fund gala game gear gems gift girl glow good gray grim guru gush gyro half hang hard hawk heat help high hill holy hope horn huts iced idea idle inch inky into iris iron item jade jazz join jolt jowl judo jugs jump junk jury keep keno kept keys kick kiln king kite kiwi knob lamb lava lazy leaf legs liar limp lion list logo loud love luau luck lung main many math maze memo menu meow mild mint miss monk nail navy need news next noon note numb obey oboe omit onyx open oval owls paid part peck play plus poem pool pose puff puma purr quad quiz race ramp real redo rich road rock roof ruby ruin runs rust safe saga scar sets silk skew slot soap solo song stub surf swan taco task taxi tent tied time tiny toil tomb toys trip tuna twin ugly undo unit urge user vast very veto vial vibe view visa void vows wall wand warm wasp wave waxy webs what when whiz wolf work yank yawn yell yoga yurt zaps zero zest zinc zone zoom"

var (
	words      = strings.Fields(wordList)
	minimal    [256]string
	minimalIdx = map[string]byte{}
)

func init() {
	if len(words) != 256 {
		panic("ur: bytewords list must have 256 words")
	}
	for i, w := range words {
		m := string(w[0]) + string(w[3])
		if _, dup := minimalIdx[m]; dup {
			panic("ur: duplicate minimal byteword " + m)
		}
		minimal[i] = m
		minimalIdx[m] = byte(i)
	}
}

var (
	ErrBytewords = errors.New("ur: invalid bytewords")
	ErrChecksum  = errors.New("ur: bytewords checksum mismatch")
)

// crcBytes is the CRC32 as the reference appends it: the uint32's memory bytes
// on a little-endian machine... which, for the reference's own CRC routine,
// equal the big-endian bytes of the standard CRC-32 (verified by test vectors).
func crcBytes(b []byte) []byte {
	var out [4]byte
	binary.BigEndian.PutUint32(out[:], crc32.ChecksumIEEE(b))
	return out[:]
}

// EncodeMinimal encodes b plus its CRC32 as minimal bytewords.
func EncodeMinimal(b []byte) string {
	var sb strings.Builder
	for _, c := range append(append([]byte(nil), b...), crcBytes(b)...) {
		sb.WriteString(minimal[c])
	}
	return sb.String()
}

// EncodeStandard encodes b plus its CRC32 as space-separated words.
func EncodeStandard(b []byte) string {
	all := append(append([]byte(nil), b...), crcBytes(b)...)
	out := make([]string, len(all))
	for i, c := range all {
		out[i] = words[c]
	}
	return strings.Join(out, " ")
}

// DecodeMinimal decodes minimal bytewords and checks the CRC32.
func DecodeMinimal(s string) ([]byte, error) {
	s = strings.ToLower(s)
	if len(s)%2 != 0 || len(s) < 10 {
		return nil, ErrBytewords
	}
	out := make([]byte, len(s)/2)
	for i := range out {
		c, ok := minimalIdx[s[2*i:2*i+2]]
		if !ok {
			return nil, ErrBytewords
		}
		out[i] = c
	}
	body, sum := out[:len(out)-4], out[len(out)-4:]
	if string(crcBytes(body)) != string(sum) {
		return nil, ErrChecksum
	}
	return body, nil
}

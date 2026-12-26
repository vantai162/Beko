# Tạo MKV > 50 GB mà không tốn 50 GB đĩa: chèn một phần tử Void 55 GB (lỗ thưa) sau 1/4 số Cluster rồi viết lại SeekHead
# và Cues, nên mọi vị trí phía sau thật sự nằm sau mốc 50 GB. ffmpeg đọc tuần tự hết Void, vì vậy đừng phát qua chỗ nối.
# Dùng: python3 sparse-mkv.py <nguồn.mkv do ffmpeg tạo> <đích.mkv>. O(n) thời gian và bộ nhớ, n = dung lượng nguồn.
import sys

HOLE = 55 * 10**9
SEGMENT, SEEK_HEAD, INFO, TRACKS, CLUSTER, CUES = "18538067", "114d9b74", "1549a966", "1654ae6b", "1f43b675", "1c53bb6b"
data = open(sys.argv[1], "rb").read()


def children(pos, end):
    while pos < end:
        start = pos
        id_len = 9 - data[pos].bit_length()
        element = data[pos : pos + id_len].hex()
        pos += id_len
        size_len = 9 - data[pos].bit_length()
        size = int.from_bytes(data[pos : pos + size_len], "big") & ((1 << 7 * size_len) - 1)
        pos += size_len
        yield element, start, pos, pos + size
        pos += size


def element(ident, body):
    return bytes.fromhex(ident) + (len(body) | 1 << 56).to_bytes(8, "big") + body


def uint(value):
    return value.to_bytes(8, "big")


def seek_head(positions):
    return element(
        SEEK_HEAD,
        b"".join(element("4dbb", element("53ab", bytes.fromhex(i)) + element("53ac", uint(p))) for i, p in positions),
    )


top = list(children(0, len(data)))
ebml, segment = data[top[0][1] : top[0][3]], next(e for e in top if e[0] == SEGMENT)
kids = list(children(segment[2], segment[3]))
info, tracks = (next(data[s:e] for i, s, _, e in kids if i == want) for want in (INFO, TRACKS))
clusters = [k for k in kids if k[0] == CLUSTER]
cues = next(k for k in kids if k[0] == CUES)

head_len = len(seek_head([(INFO, 0), (TRACKS, 0), (CUES, 0)]))
split = len(clusters) // 4
moved = {}
pos = head_len + len(info) + len(tracks)
for n, (_, start, _, end) in enumerate(clusters):
    pos += 9 + HOLE if n == split else 0
    moved[start - segment[2]] = pos
    pos += end - start

cue_points = b""
for ident, _, body, end in children(cues[2], cues[3]):
    if ident != "bb":
        continue
    point = b""
    for child, start, child_body, child_end in children(body, end):
        if child != "b7":
            point += data[start:child_end]
            continue
        fields = (
            element("f1", uint(moved[int.from_bytes(data[b:e], "big")])) if i == "f1" else data[s:e]
            for i, s, b, e in children(child_body, child_end)
        )
        point += element("b7", b"".join(fields))
    cue_points += element("bb", point)
cues_out = element(CUES, cue_points)

with open(sys.argv[2], "wb") as out:
    out.write(ebml + bytes.fromhex(SEGMENT) + ((pos + len(cues_out)) | 1 << 56).to_bytes(8, "big"))
    out.write(seek_head([(INFO, head_len), (TRACKS, head_len + len(info)), (CUES, pos)]) + info + tracks)
    for n, (_, start, _, end) in enumerate(clusters):
        if n == split:
            out.write(b"\xec" + (HOLE | 1 << 56).to_bytes(8, "big"))
            out.seek(HOLE, 1)
        out.write(data[start:end])
    out.write(cues_out)

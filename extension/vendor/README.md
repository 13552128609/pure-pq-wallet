# Vendored libraries

Copied unmodified from the npm registry tarballs; verify with `npm view <pkg>@<version> dist.integrity`.

| File | Package | License | npm integrity (sha512 of the tarball) | sha256 of the file |
| --- | --- | --- | --- | --- |
| jsQR.js | jsqr@1.4.0 (dist/jsQR.js) | Apache-2.0 (LICENSE.jsQR) | sha512-dxLob7q65Xg2DvstYkRpkYtmKm2sPJ9oFhrhmudT1dZvNFFTlroai3AWSpLey/w5vMcLBXRgOJsbXpdN9HzU/A== | bc40c8a15196236b2314db0856f72ca0b49980cd5413b8c852a7349f5fee0859 |
| qrcode.js | qrcode-generator@1.4.4 (qrcode.js) | MIT (LICENSE.qrcode-generator) | sha512-HM7yY8O2ilqhmULxGMpcHSF1EhJJ9yBj8gvDEuZ6M+KGJ0YY2hKpnXvRD+hZPLrDVck3ExIGhmPtSdcjC+guuw== | 18ae399f81182bc9de916e9c77b195df20cc58d6f2d55a62b085a299f1bf1780 |

Both were checked for network, eval and storage calls (none). They run only in
extension pages and the offline signer page, never in web pages.

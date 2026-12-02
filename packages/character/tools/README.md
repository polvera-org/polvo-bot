# Mesh build

`build_mesh.py` turns the MakeHuman base mesh and morph targets into `../assets/dither-mesh.json`,
the file the `dither` style loads. It is kept here to say how that file was made; nothing in the
build or the tests runs it. `lips.py` is a helper it imports.

The MakeHuman files themselves (about 6.5 MB) are not in this repository. To build the mesh again,
put them in `tools/models/` (that folder is not committed) in this layout, then run the script from
this folder with Python 3 and numpy:

| Path the script reads | What it is |
| --- | --- |
| `models/base.obj` | the MakeHuman base mesh (hm08) |
| `models/all/<group>/*.target` | the face targets of `head`, `forehead`, `eyebrows`, `eyes`, `nose`, `mouth`, `cheek`, `chin`, `ears`, `neck` |
| `models/all/macrodetails/asian-female-young.target` | a heritage target |
| `models/macro/african-female-young.target`, `caucasian-female-young.target`, `universal-female-young-averagemuscle-minweight.target` | heritage and build targets |
| `models/expr/african/*.target`, `models/expr/caucasian/*.target` | the expression units (eye closure, brows, mouth) |

    python3 build_mesh.py

The files come from MakeHuman 1.1 (makehumancommunity.org, the `makehuman` repository's `data/3dobjs`
and `data/targets` folders), released as CC0 1.0. The folder names above are the ones the script
expects; where they sit upstream was not checked again when the script was copied here.

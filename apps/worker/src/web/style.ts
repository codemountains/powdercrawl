export const css = `
@font-face{font-family:Geist;src:url("/fonts/geist-powdercrawl-550.woff2") format("woff2");font-style:normal;font-weight:550;font-display:swap}
:root{color-scheme:light;--ink:#152f38;--muted:#49616a;--accent:#07596b;--line:#bdcfd3;--wash:#ecf4f5;--paper:#fcfefd;font:100%/1.65 "Source Sans 3","Hiragino Sans",system-ui,sans-serif;color:var(--ink);background:var(--paper)}
*{box-sizing:border-box}
body{margin:0}
a{color:var(--accent);text-underline-offset:.21em}
a:hover{text-decoration-thickness:2px}
:focus-visible{outline:3px solid #ac5116;outline-offset:4px}
.wrap{width:min(100% - 2.5rem,68rem);margin-inline:auto}
.skip{position:absolute;left:.5rem;top:-10rem;background:white;padding:.5rem;z-index:1}
.skip:focus{top:.5rem}
header{border-top:4px solid var(--accent);border-bottom:1px solid var(--line)}
header .wrap,.foot{display:flex;align-items:center;justify-content:space-between;gap:1rem;flex-wrap:wrap}
header .wrap{min-height:4.3rem;padding-block:.6rem}
.brand{display:inline-flex;align-items:center;gap:.35rem;color:var(--ink);font-family:Geist,Arial,sans-serif;font-size:1.55rem;font-weight:550;letter-spacing:-.035em;text-decoration:none}
.brand img{display:block}
nav,.pills{display:flex;flex-wrap:wrap;align-items:center;gap:.75rem 1.4rem}
nav a{font-size:.95rem;font-weight:600;color:var(--ink);text-decoration:none}
nav a:hover{text-decoration:underline}
.lang{padding-inline-start:1rem;border-inline-start:1px solid var(--line)}
main{padding-bottom:4rem;min-height:65vh}
.intro{background:var(--wash);border-bottom:1px solid var(--line);padding:clamp(2.2rem,5vw,4.6rem) 0 clamp(2rem,4vw,3.5rem)}
.intro h1{margin:0;letter-spacing:-.045em;line-height:1.25;font-size:clamp(1.9rem,4.5vw,3.3rem);text-wrap:balance}
.hero h1{font-size:clamp(2.3rem,6vw,4.9rem);line-height:1.18}
.intro p{margin:1.1rem 0 0;color:var(--muted);max-width:52rem;font-size:1.075rem}
section{margin-top:2.25rem}
section p{max-width:55rem}
h2{margin:0 0 .75rem;font-size:clamp(1.25rem,3vw,1.6rem);line-height:1.45;letter-spacing:-.02em}
form{max-width:38rem}
label{display:block;font-weight:650;margin-bottom:.35rem}
.fields{display:flex;gap:.5rem}
input,button{font:inherit;padding:.6rem .85rem;border-radius:.22rem}
input{flex:1;min-width:0;border:1px solid #849aa2;background:white;color:var(--ink)}
button{color:white;background:var(--accent);border:1px solid var(--accent);font-weight:650;cursor:pointer}
button:hover{background:#064d5d}
.scroll{overflow-x:auto;max-width:100%;border-top:2px solid var(--ink);margin-block:1rem .5rem}
table{border-collapse:collapse;width:100%;text-align:start;font-variant-numeric:tabular-nums;font-size:.95rem;line-height:1.5}
th,td{border-bottom:1px solid var(--line);padding:.72rem .9rem;text-align:start;vertical-align:top}
th{font-size:.875rem;font-weight:650;white-space:nowrap;background:#edf3f4}
td{min-width:5rem}
td:first-child{font-weight:600}
tbody tr:nth-child(even){background:#f4f8f8}
.pills{list-style:none;padding:0;margin:.9rem 0}
.pills a{font-weight:600}
footer{border-top:1px solid var(--line);background:#f1f6f6;padding:1.5rem 0;color:var(--muted)}
footer .pills{gap:.35rem 1.1rem;font-size:.9rem}
@media(max-width:40rem){.wrap{width:calc(100% - 2rem)}header .wrap{gap:.35rem;padding-block:.55rem .8rem}nav{gap:.4rem .8rem}.lang{padding-inline-start:.6rem}.intro h1{overflow-wrap:anywhere}.scroll{margin-right:-.25rem}th,td{padding:.55rem .65rem}td{min-width:4rem}}
`

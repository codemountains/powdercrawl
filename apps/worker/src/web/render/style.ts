export const css = `
@font-face{font-family:Geist;src:url("/fonts/geist-latin.woff2") format("woff2");font-style:normal;font-weight:400 700;font-display:swap}
:root{
  color-scheme:light dark;
  --ink:light-dark(#262626,#e5edf2);
  --deep:light-dark(#0b3a4a,#deeff5);
  --muted:light-dark(#62666a,#a6b5bf);
  --accent:light-dark(#116582,#79cce7);
  --on-accent:light-dark(white,#09212d);
  --line:light-dark(#e0e2e3,#2b3943);
  --paper:light-dark(white,#10171d);
  --surface:light-dark(white,#172129);
  --ice:light-dark(#f3f9fb,#182b35);
  --hover:light-dark(#00000008,#ffffff0d);
  --control-border:light-dark(#d6e6ec,#42535f);
  --frame:min(69.5rem,calc(100% - 2.5rem));
  --display:Geist,Arial,"Hiragino Sans","Yu Gothic",system-ui,sans-serif;
  font:100%/1.65 Arial,"Hiragino Sans","Yu Gothic",system-ui,sans-serif;
  -webkit-font-smoothing:antialiased;
  color:var(--ink);
  background:var(--paper)
}
:root[data-theme="light"]{color-scheme:light}
:root[data-theme="dark"]{color-scheme:dark;--mono-filter:invert(1);--snowflake-filter:brightness(1.55)}
@media(prefers-color-scheme:dark){:root:not([data-theme]){--mono-filter:invert(1);--snowflake-filter:brightness(1.55)}}
img:is([src="/clients/openai.svg"],[src="/clients/github.svg"],[src="/clients/cursor.svg"]){filter:var(--mono-filter,none)}
*{box-sizing:border-box}
body{margin:0}
a{color:var(--accent);text-underline-offset:.21em}
a:hover{text-decoration-thickness:2px}
:focus-visible{outline:3px solid light-dark(#ac5116,#f2b179);outline-offset:4px}
.wrap{width:min(100% - 2.5rem,68rem);margin-inline:auto}
.skip{position:absolute;left:.5rem;top:-10rem;background:var(--paper);padding:.5rem;z-index:10}
.skip:focus{top:.5rem}
nav,.pills{display:flex;flex-wrap:wrap;align-items:center;gap:.75rem 1.4rem}
nav a{font-size:.95rem;font-weight:600;color:var(--ink);text-decoration:none}
nav a:hover{text-decoration:underline}
main{padding-bottom:4rem;min-height:65vh}
section{margin-top:2.25rem}
section p{max-width:55rem}
h2{margin:0 0 .75rem;font-size:clamp(1.25rem,3vw,1.6rem);line-height:1.45;letter-spacing:-.02em}
form{max-width:38rem}
label{display:block;font-weight:650;margin-bottom:.35rem}
input,button{font:inherit;padding:.6rem .85rem;border-radius:.22rem}
input{flex:1;min-width:0;border:1px solid light-dark(#849aa2,#647b87);background:var(--surface);color:var(--ink)}
button{color:var(--on-accent);background:var(--accent);border:1px solid var(--accent);font-weight:650;cursor:pointer}
button:hover{background:light-dark(#064d5d,#97dff5)}
.scroll{overflow-x:auto;max-width:100%;border-top:2px solid var(--ink);margin-block:1rem .5rem}
table{border-collapse:collapse;width:100%;text-align:start;font-variant-numeric:tabular-nums;font-size:.95rem;line-height:1.5}
th,td{border-bottom:1px solid var(--line);padding:.72rem .9rem;text-align:start;vertical-align:top}
th{font-size:.875rem;font-weight:650;white-space:nowrap;background:light-dark(#edf3f4,var(--ice))}
td{min-width:5rem}
td:first-child{font-weight:600}
tbody tr:nth-child(even){background:light-dark(#f4f8f8,var(--surface))}
.pills{list-style:none;padding:0;margin:.9rem 0}
.pills a{font-weight:600}
footer{border-top:1px solid var(--line);background:var(--paper);color:var(--muted)}
.foot{display:flex;align-items:center;justify-content:space-between;gap:1rem;flex-wrap:wrap;width:var(--frame);min-height:5.5rem;margin-inline:auto;padding:1rem clamp(1.25rem,4vw,3.5rem);border-inline:1px solid transparent}
.foot b{color:var(--ink);font:550 1.1rem Geist,sans-serif;letter-spacing:-.035em}
.foot .pills{margin:0;gap:.25rem}
.foot a{display:inline-flex;align-items:center;gap:.25rem;padding:.375rem .625rem;border-radius:.5rem;color:var(--muted);font-size:.875rem;font-weight:500;line-height:1.25rem;white-space:nowrap;text-decoration:none}
.foot a:hover{background:var(--hover);color:var(--ink)}
.foot a .icon{width:.875rem;height:.875rem}
.foot a img{opacity:.7}
.foot a:hover img{opacity:1}
footer :focus-visible{outline:2px solid var(--accent);outline-offset:3px}
@media(max-width:39.99rem){.foot{padding-inline:clamp(1rem,7vw,2rem)}}
@media(max-width:47.99rem){:root{--frame:calc(100% - 1.25rem)}.foot{flex-direction:column;align-items:flex-start;padding-block:1.5rem}.foot .pills{display:grid;grid-template-columns:repeat(2,max-content);gap:.25rem .5rem;margin-inline-start:-.625rem}}
@media(max-width:40rem){.wrap{width:calc(100% - 2rem)}nav{gap:.4rem .8rem}.scroll{margin-right:-.25rem}th,td{padding:.55rem .65rem}td{min-width:4rem}}
`;

export const fixture = `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Reading list · Pi QA</title>
<style>
*{box-sizing:border-box}body{font:17px system-ui;background:#edf3fa;color:#172f48;margin:0}
main{max-width:700px;padding:32px 20px;margin:0 auto}h1{letter-spacing:-1px}section{margin:15px 0;border-radius:12px;background:#fff;padding:20px}
button,input{font:inherit;padding:10px 14px;border-radius:6px;max-width:100%;margin:4px;border:1px solid #7b92a8}
button{background:#154d70;color:white}button:focus-visible,input:focus-visible{outline:3px solid orange}
small{color:#326657;font-weight:bold;letter-spacing:2px}input[type=checkbox]{width:20px;height:20px}
</style>
<main><small>SAMPLE / LOCAL ONLY</small><h1>Reading list</h1>
<section><form><label>Title <input data-testid="book" required maxlength="48"></label>
<button data-testid="add" type="submit">Add</button></form>
<output data-testid="result" hidden></output></section>
<section><label><input type="checkbox" data-testid="only"> Only unread</label>
<button id="panel" data-testid="panel" aria-expanded="false">More</button>
<div hidden id="more"><button data-testid="tips" id="tips">Help</button>
<p hidden data-testid="guide" id="guide">Select a title and press Add.</p></div></section></main>
<script>
document.querySelector('form').onsubmit=e=>{e.preventDefault();const out=document.querySelector('output');out.hidden=false;out.textContent='Added '+document.querySelector('input').value}
document.querySelector('#panel').onclick=e=>{const more=document.querySelector('#more');more.hidden=!more.hidden;e.currentTarget.setAttribute('aria-expanded',String(!more.hidden))}
document.querySelector('#tips').onclick=()=>document.querySelector('#guide').hidden=false
</script></html>`

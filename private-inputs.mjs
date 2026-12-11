// Access codes and service credentials are not account passwords. Keep their
// presentation masked without creating password-manager login fields in Chrome.
export function setPrivateMask(input,masked=true,{supportsMask=globalThis.CSS?.supports?.('-webkit-text-security','disc')===true}={}){
  input.dataset.masked=String(masked);input.classList.toggle('private-masked',masked);
  // Preserve masking in browsers without text-security support.
  input.type=masked&&!supportsMask?'password':'text';
}
export function preparePrivateInputs(root=document){
  for(const input of root.querySelectorAll('[data-private-input]')){
    input.autocomplete='off';input.spellcheck=false;input.setAttribute('autocapitalize','off');input.setAttribute('data-1p-ignore','true');input.setAttribute('data-lpignore','true');input.setAttribute('data-bwignore','true');setPrivateMask(input);
  }
}
if(typeof document!=='undefined')preparePrivateInputs();

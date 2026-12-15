// Accessing window.localStorage itself can throw when storage is disabled.
export const storage={
  getItem(key:string) {
    try{return localStorage.getItem(key);}catch{return null;}
  },
  setItem(key:string,value:string) {
    try{localStorage.setItem(key,value);}catch{/* Keep the current React state. */}
  },
};

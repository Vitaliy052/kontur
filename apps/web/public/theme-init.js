// Apply the saved appearance before the stylesheet and application load.
try{document.documentElement.dataset.theme=localStorage.getItem('kontur.theme')==='light'?'light':'dark';}
catch{document.documentElement.dataset.theme='dark';}

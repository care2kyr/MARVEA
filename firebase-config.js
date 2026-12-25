
const firebaseConfig = {
  apiKey: "AIzaSyDC2Qc88exIoeL4rTH0l-eqdxJsEGiQZkg",
  authDomain: "marvea-3a50c.firebaseapp.com",
  projectId: "marvea-3a50c",
  storageBucket: "marvea-3a50c.firebasestorage.app",
  messagingSenderId: "945084487339",
  appId: "1:945084487339:web:58c58c9c99c2fe009b89ee",
  measurementId: "G-KPBYE7ELKJ"
};

firebase.initializeApp(firebaseConfig);

window.marveaAuth = firebase.auth();

window.marveaDB = firebase.firestore();

console.log("MARVÉA FIREBASE SERVICES READY");

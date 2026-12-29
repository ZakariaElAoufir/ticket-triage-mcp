import { openDatabase, resetDatabase } from "./database.js";

const db = openDatabase();
resetDatabase(db);
db.close();
console.log("Ticket database restored to the sample tickets.");

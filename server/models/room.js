const ObjectId = require("mongodb").ObjectId;

class Rooms 
{
  constructor(db) 
  {
    this.db = db;
  }

  async create(title, userId) {
    if (!title || !userId) {
      throw new Error("Missing required parameter(s)");
    }

    const exists = await this.roomExists(title, userId);
    if (exists) {
      throw new Error("Room already exists");
    }

    await this.db.connect();
    const conn = this.db.getConnection();
    const roomsCollection = conn.collection("rooms");

    const newRoom = {
      userId: userId,
      title: title,
      created_at: new Date(),
    };

    const result = await roomsCollection.insertOne(newRoom);

    return result.insertedId;
  }

  async getUserRooms(userId) 
  {
    await this.db.connect();
    const conn = this.db.getConnection();

    const roomsCollection = conn.collection("rooms");

    const result = await roomsCollection.find({ userId: userId }).toArray();

    return result;
  }

  async getOwner(roomId) 
  {
    if (!ObjectId.isValid(roomId)) {
      return null;
    }

    await this.db.connect();
    const conn = this.db.getConnection();

    const roomsCollection = conn.collection("rooms");

    const room = await roomsCollection.findOne({
      _id: ObjectId.createFromHexString(roomId),
    });

    return room ? room.userId : null;
  }

  async getContent(roomId) 
  {
    await this.db.connect();
    const conn = this.db.getConnection();
    const roomsCollection = conn.collection("rooms");
    if (!ObjectId.isValid(roomId)) 
        {
      return null; // Évite d'envoyer une requête invalide
    }

    const result = await roomsCollection.findOne({ _id: new ObjectId(roomId) });

    return result;
  }

  async findByTitle(title) {
    await this.db.connect();
    return this.db.getConnection().collection('rooms').find({ title }).limit(2).toArray();
  }

  async delete(roomId) 
  {
    if (!ObjectId.isValid(roomId)) {
      return false;
    }

    await this.db.connect();
    const conn = this.db.getConnection();

    const roomsCollection = conn.collection("rooms");

    const roomResult = await roomsCollection.deleteOne({
      _id: ObjectId.createFromHexString(roomId),
    });

    if (roomResult.deletedCount != 1) return false;

    return true;
  }

  async rename(roomId, userId, newTitle) 
  {
    if (!ObjectId.isValid(roomId)) {
      return false;
    }

    await this.db.connect();
    const conn = this.db.getConnection();

    const roomsCollection = conn.collection("rooms");

    const existingRoom = await roomsCollection.findOne({
      title: newTitle,
      userId: userId,
    });

    if (existingRoom)
      throw new Error(`Room with name '${newTitle}' already exists.`);

    const result = await roomsCollection.updateOne(
      { _id: ObjectId.createFromHexString(roomId), userId: userId },
      { $set: { title: newTitle } }
    );

    if (result.modifiedCount != 1) return false;

    return true;
  }

  async roomExists(title, userId) 
  {
    try 
    {
      await this.db.connect();
      const conn = this.db.getConnection();
      const existingRoom = await conn.collection("rooms").findOne({
        title: title.toUpperCase(),
        userId: userId,
      });
      return !!existingRoom;
    } catch (error) 
    {
      throw new Error(`Database error (${error})`);
    }
  }
}

module.exports = Rooms;

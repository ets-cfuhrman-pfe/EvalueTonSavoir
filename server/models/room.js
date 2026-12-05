const ObjectId = require("mongodb").ObjectId;

const isDuplicateKeyError = (error) =>
  error?.code === 11000 || error?.code === 11001;

class Rooms 
{
  constructor(db) 
  {
    this.db = db;
  }

  async ensureIndexes() {
    await this.db.connect();
    const roomsCollection = this.db.getConnection().collection("rooms");

    // Normalize legacy titles so uniqueness is case-insensitive per teacher.
    const rooms = await roomsCollection.find({}, { projection: { title: 1 } }).toArray();
    for (const room of rooms) {
      const normalizedTitle = typeof room.title === "string" ? room.title.toUpperCase().trim() : "";
      if (room.title !== normalizedTitle) {
        await roomsCollection.updateOne({ _id: room._id }, { $set: { title: normalizedTitle } });
      }
    }

    // Keep the oldest room when duplicates already exist for the same teacher + title.
    const duplicates = await roomsCollection.aggregate([
      {
        $group: {
          _id: { userId: "$userId", title: "$title" },
          ids: { $push: "$_id" },
          count: { $sum: 1 },
        },
      },
      { $match: { count: { $gt: 1 } } },
    ]).toArray();

    for (const duplicate of duplicates) {
      const sortedIds = [...duplicate.ids].sort((a, b) => String(a).localeCompare(String(b)));
      const [, ...extraIds] = sortedIds;
      if (extraIds.length) {
        await roomsCollection.deleteMany({ _id: { $in: extraIds } });
      }
    }

    await roomsCollection.createIndex(
      { userId: 1, title: 1 },
      { unique: true, name: "userId_title_unique" }
    );
  }

  async create(title, userId) {
    if (!title || !userId) {
      throw new Error("Missing required parameter(s)");
    }

    const normalizedTitle = title.toUpperCase().trim();

    const exists = await this.roomExists(normalizedTitle, userId);
    if (exists) {
      throw new Error("Room already exists");
    }

    await this.db.connect();
    const conn = this.db.getConnection();
    const roomsCollection = conn.collection("rooms");

    const newRoom = {
      userId: userId,
      title: normalizedTitle,
      created_at: new Date(),
    };

    try {
      const result = await roomsCollection.insertOne(newRoom);
      return result.insertedId;
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new Error("Room already exists");
      }
      throw error;
    }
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
    // Join links may arrive lowercase; titles are always stored uppercase.
    const normalizedTitle = typeof title === "string" ? title.toUpperCase().trim() : title;
    if (!normalizedTitle) return [];
    return this.db.getConnection().collection('rooms').find({ title: normalizedTitle }).limit(2).toArray();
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

    const normalizedTitle = newTitle.toUpperCase().trim();

    await this.db.connect();
    const conn = this.db.getConnection();

    const roomsCollection = conn.collection("rooms");

    const existingRoom = await roomsCollection.findOne({
      title: normalizedTitle,
      userId: userId,
      _id: { $ne: ObjectId.createFromHexString(roomId) },
    });

    if (existingRoom)
      throw new Error("Room already exists");

    try {
      const result = await roomsCollection.updateOne(
        { _id: ObjectId.createFromHexString(roomId), userId: userId },
        { $set: { title: normalizedTitle } }
      );

      if (result.matchedCount !== 1) return false;

      return true;
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new Error("Room already exists");
      }
      throw error;
    }
  }

  async roomExists(title, userId) 
  {
    try 
    {
      await this.db.connect();
      const conn = this.db.getConnection();
      const existingRoom = await conn.collection("rooms").findOne({
        title: title.toUpperCase().trim(),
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

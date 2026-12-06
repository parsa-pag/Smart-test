package com.example.data

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import kotlinx.coroutines.flow.Flow

@Dao
interface ExamHistoryDao {
  @Query("SELECT * FROM exam_history ORDER BY createdAtMillis DESC")
  fun getAllHistory(): Flow<List<ExamHistoryEntity>>

  @Insert(onConflict = OnConflictStrategy.REPLACE)
  suspend fun insertHistory(entity: ExamHistoryEntity): Long

  @Query("DELETE FROM exam_history WHERE id = :id")
  suspend fun deleteById(id: Long)

  @Query("DELETE FROM exam_history")
  suspend fun deleteAll()
}
